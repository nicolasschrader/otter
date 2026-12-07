/**
 * The tools Otter gives the agents it runs: the user's mailboxes and
 * calendars, whatever provider each one uses, so an agent needs no mail CLI
 * of its own, and the app's color themes. The shell serves them (the Mac app:
 * an MCP server that Claude and Codex are pointed at, and other agents on the Mac given a token, apps/otter-desktop
 * agent/mcp-server.ts) and says who is calling; tools that change a mailbox ask that chat's user first, the way
 * the agents' own approvals do, unless the chat has full access.
 */

import { readJson, writeJson } from "../../../json-file.ts";
import { logger } from "../../../logger.ts";
import { isUserModuleEnabled, runs } from "../../../modules.ts";
import { turnChat } from "../turn-chats.ts";
import type { ApprovalDecision, ApprovalRequest } from "../types.ts";
import { browserTools, hasBrowser } from "./browser.ts";
import { calendarTools } from "./calendar.ts";
import { mailTools } from "./mail.ts";
import { themeTools } from "./themes.ts";
import type { AgentTool, ToolArgs, ToolCaller } from "./tool.ts";

export type { AgentTool, ToolCaller, ToolFiles } from "./tool.ts";

const TOOLS: AgentTool[] = [...mailTools, ...calendarTools, ...themeTools, ...browserTools];

/** What the extensions here add (Accounting's ledger): theirs while they run. */
const contributed: AgentTool[] = [];

/**
 * Adds an extension's tools to what every agent gets. A name is taken once. Returns how to take
 * them back, for an extension that fails to start.
 */
export function registerAgentTools(tools: readonly AgentTool[]): () => void {
  const taken = new Set([...TOOLS, ...contributed].map((t) => t.name));
  for (const tool of tools) {
    if (taken.has(tool.name)) throw new Error(`The tool ${tool.name} is already registered.`);
    taken.add(tool.name);
  }
  contributed.push(...tools);
  return () => {
    for (const tool of tools) contributed.splice(contributed.indexOf(tool), 1);
  };
}

export const OTTER_TOOLS_SERVER = "otter";

/** Every tool's name of Otter's own, whichever this app has: what a gateway plugin declares it may lend. */
export const agentToolNames = (): string[] => TOOLS.map((t) => t.name);

export function toolTitle(name: string): string | undefined {
  return [...TOOLS, ...contributed].find((t) => t.name === name)?.title;
}

const hasMail = () => runs("mail") && isUserModuleEnabled("mail");
const hasCalendar = () => runs("calendar") && isUserModuleEnabled("calendar");
const hasBrowserModule = () => hasBrowser() && isUserModuleEnabled("browser");

/** Mail's tools (views are mail's too) and the calendar's go with their modules, as the user has them on; the browser's with an app that has one. */
function available(tool: AgentTool): boolean {
  if (themeTools.includes(tool)) return true;
  if (calendarTools.includes(tool)) return hasCalendar();
  if (browserTools.includes(tool)) return hasBrowserModule();
  return hasMail();
}

/** This device has tools to lend an agent elsewhere (an OpenClaw gateway's): mail, calendars or a browser. */
export function hostsTools(): boolean {
  return hasMail() || hasCalendar() || hasBrowserModule();
}

/** The tools a caller can use: attachments need files on the device, and its access may leave out changes. */
export function agentTools(caller: ToolCaller): AgentTool[] {
  const access = caller.access?.() ?? "full-access";
  return [...TOOLS.filter(available), ...contributed, ...(caller.tools ?? [])].filter(
    (t) =>
      (!t.needsFiles || caller.files) &&
      (t.readOnly || access === "full-access" || (access === "safe" && !t.permanent)),
  );
}

type Pending = { caller: ToolCaller; resolve: (decision: ApprovalDecision | "cancel") => void };

const pending = new Map<string, Pending>();
const allowed = new WeakMap<ToolCaller, Set<string>>();

/** What each chat allowed for itself, kept across restarts: chat id → tools (or a tool's `approval`). */
const ALLOWED_FILE = "tool-approvals.json";
const KEPT_CHATS = 500;
/** One at a time: two chats allowing at once mustn't write over each other. */
let saving = Promise.resolve();

async function chatAllowed(chatId: string): Promise<string[]> {
  await saving;
  return (await readJson<Record<string, string[]>>(ALLOWED_FILE))?.[chatId] ?? [];
}

function allowForChat(chatId: string, key: string): Promise<void> {
  return (saving = saving
    .then(async () => {
      const all = (await readJson<Record<string, string[]>>(ALLOWED_FILE)) ?? {};
      const keys = all[chatId] ?? [];
      delete all[chatId];
      all[chatId] = [...new Set([...keys, key])];
      await writeJson(ALLOWED_FILE, Object.fromEntries(Object.entries(all).slice(-KEPT_CHATS)));
    })
    .catch((error: unknown) =>
      logger.info("agent", "tool approval not kept", { error: String(error) }),
    ));
}

export function answerToolApproval(approvalId: string, decision: ApprovalDecision): boolean {
  const waiting = pending.get(approvalId);
  waiting?.resolve(decision);
  return Boolean(waiting);
}

export function cancelToolApprovals(caller: ToolCaller): void {
  for (const waiting of pending.values()) if (waiting.caller === caller) waiting.resolve("cancel");
}

async function confirm(
  tool: AgentTool,
  caller: ToolCaller,
  detail: string,
  signal: AbortSignal | undefined,
): Promise<void> {
  const key = tool.approval ?? tool.name;
  // Stopped while the mode or the chat's allowance was read: it doesn't happen.
  if ((await caller.mode()) === "full-access" || allowed.get(caller)?.has(key))
    return signal?.throwIfAborted();
  const turn = caller.turn();
  if (!turn) throw new Error("No one is there to approve this.");
  const chatId = turnChat(turn.requestId);
  if (chatId && (await chatAllowed(chatId)).includes(key)) return signal?.throwIfAborted();
  signal?.throwIfAborted();
  const approval: ApprovalRequest = {
    id: crypto.randomUUID(),
    kind: "tool",
    title: tool.title,
    detail,
    choices: ["once", "session", "deny"],
  };
  const decision = await new Promise<ApprovalDecision | "cancel">((resolve) => {
    pending.set(approval.id, { caller, resolve });
    // The agent stopped waiting: allowing it now would act behind its back.
    signal?.addEventListener("abort", () => resolve("cancel"), { once: true });
    turn.emit({ requestId: turn.requestId, type: "approval", approval });
  });
  pending.delete(approval.id);
  turn.emit({ requestId: turn.requestId, type: "approvalResolved", approvalId: approval.id });
  if (decision === "session" || decision === "always") {
    const tools = allowed.get(caller) ?? new Set<string>();
    allowed.set(caller, tools.add(key));
    if (chatId) await allowForChat(chatId, key);
    signal?.throwIfAborted();
  } else if (decision !== "once") {
    throw new Error(decision === "cancel" ? "Stopped by the user." : "The user declined.");
  }
}

/** What a tool answers: text, or a picture (a browser tab's). */
export type ToolResult = {
  text: string;
  image?: { image: string; mimeType: string };
  isError: boolean;
};

const isImage = (value: unknown): value is { image: string; mimeType: string } =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as { image?: unknown }).image === "string" &&
  typeof (value as { mimeType?: unknown }).mimeType === "string";

const lastChange = new WeakMap<ToolCaller, Promise<unknown>>();

/**
 * Runs a tool for a caller: its result as JSON text, or what went wrong.
 * Changes run one after another in the order they were asked for (agents
 * send "add a label" and "remove it" at once); reads don't wait. `signal`
 * aborts when the caller stops waiting for the answer.
 */
export function runAgentTool(
  caller: ToolCaller,
  name: string,
  args: ToolArgs,
  signal?: AbortSignal,
): Promise<ToolResult> {
  const tool = agentTools(caller).find((t) => t.name === name);
  if (!tool) return Promise.resolve({ text: `No tool "${name}".`, isError: true });
  if (tool.readOnly) return run(tool, caller, args, signal);
  const result = (lastChange.get(caller) ?? Promise.resolve()).then(() =>
    run(tool, caller, args, signal),
  );
  lastChange.set(caller, result);
  return result;
}

async function run(
  tool: AgentTool,
  caller: ToolCaller,
  args: ToolArgs,
  signal: AbortSignal | undefined,
): Promise<ToolResult> {
  const name = tool.name;
  // Stopped while it waited its turn behind another change: it doesn't happen.
  if (signal?.aborted) return { text: "Stopped by the user.", isError: true };
  logger.info("agent", "tool", { tool: name });
  const turn = caller.turn();
  try {
    const result = await tool.run(args, {
      caller,
      confirm: (detail) => confirm(tool, caller, detail, signal),
      changed: (change) => {
        if (turn) turn.emit({ requestId: turn.requestId, type: "change", change });
      },
    });
    if (isImage(result)) return { text: "", image: result, isError: false };
    const text = typeof result === "string" ? result : JSON.stringify(result ?? { ok: true });
    return { text, isError: false };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.info("agent", "tool failed", { tool: name, error: message });
    return { text: message, isError: true };
  }
}
