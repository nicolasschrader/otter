import {
  toBase64,
  fromBase64,
  utf8Encode,
  agentSettings,
  logger,
  platform,
  readAttachment,
  chatFile,
  chatFilePath,
  downloadChatFile,
  openClawStep,
  agentTools,
  cancelToolApprovals,
  hostsTools,
  runAgentTool,
  REMOTE_TOOL_INSTRUCTIONS,
} from "@otter/core/extension-kit";
import type {
  AgentContext,
  AgentTool,
  AgentType,
  ApprovalDecision,
  ApprovalRequest,
  BrowserView,
  BrowserEvents,
  ChatEvent,
  ChatQuestion,
  ChatProvider,
  AgentRun,
  ChatSession,
  ChatSessionMessage,
  Emit,
  ForkPoint,
  ToolCaller,
  ToolStep,
} from "@otter/core/extension-kit";
import { OPENCLAW_DEFAULTS, type OpenClawSettings } from "./settings.ts";
import {
  GatewayBrowserDeviceAuthLifecycle,
  GatewayProtocolClient,
  GatewayProtocolRequestError,
  type EventFrame,
  type GatewayBrowserDeviceAuthPlan,
  type GatewayBrowserDeviceIdentity,
} from "@openclaw/gateway-client/browser";
import { OpenClawText, openClawMessageText as textOf } from "./openclaw-stream.ts";
import { createTalks, talkReady, type TalkGateway } from "./openclaw-talk.ts";
import {
  agentAvatar,
  changeOpenClaw,
  openClawModels,
  type GatewayAgent,
  type OpenClawChange,
  type OpenClawModels,
  type Request,
} from "./models.ts";
import {
  channelTargets,
  listTasks,
  promptedTask,
  removeTask,
  runRows,
  runTask,
  saveTask,
  setTaskEnabled,
  setTaskPrompt,
  taskModels,
  taskRuns,
  type CronGateway,
} from "./schedules.ts";

const CONNECT_TIMEOUT_MS = 8_000;
/** What a request waits for unless it says otherwise; without one, a request on a dead socket waits forever. */
const REQUEST_TIMEOUT_MS = 30_000;
const FILE_TIMEOUT_MS = 120_000;
/** The gateway's limit on one message (25 MB), less room for the frame around it. */
const MAX_MESSAGE_BYTES = 24 * 1024 * 1024;
/**
 * What this device asks for: what OpenClaw's own apps hold. The gateway counts
 * a chat's turns as the owner's (its `nodes` tool, its own settings) only from a
 * device with `operator.admin`. A device paired with fewer signs in with the
 * scopes it has, and asks for the rest separately (`allowOpenClawFullAccess`),
 * as the gateway refuses a paired device that just asks for more.
 */
const SCOPES = [
  "operator.read",
  "operator.write",
  "operator.approvals",
  "operator.questions",
  "operator.admin",
  "operator.pairing",
];

export function normalizeOpenClawUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (/^wss?:\/\//i.test(trimmed)) return trimmed;
  if (/^https?:\/\//i.test(trimmed)) return trimmed.replace(/^http/i, "ws");
  return `wss://${trimmed}`;
}

/** A setup code (`openclaw qr --setup-code-only`): base64url JSON of the address and a bootstrap token. */
export type OpenClawSetupCode = { url: string; bootstrapToken: string; expiresAtMs?: number };

export function parseOpenClawSetupCode(code: string): OpenClawSetupCode | null {
  try {
    const json = JSON.parse(atob(code.trim().replace(/-/g, "+").replace(/_/g, "/"))) as Record<
      string,
      unknown
    >;
    if (typeof json.url !== "string" || typeof json.bootstrapToken !== "string") return null;
    return {
      url: json.url,
      bootstrapToken: json.bootstrapToken,
      ...(typeof json.expiresAtMs === "number" ? { expiresAtMs: json.expiresAtMs } : {}),
    };
  } catch {
    return null;
  }
}

const base64url = (bytes: Uint8Array) =>
  toBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

type Gateway = {
  url: string;
  client: GatewayProtocolClient<GatewayBrowserDeviceAuthPlan>;
  scopes: string[];
  /** What the gateway says it answers, its plugins' methods included. */
  methods: string[];
  capabilities: string[];
  woke: () => void;
};

/** The Otter plugin's: Otter's tools, lent to the gateway's agents while this device is there. */
const TOOLS_NEXT = "otter.tools.next";
const TOOLS_POLL_MS = 25_000;

/** The Otter plugin's: a message sent as the channel's owner (`extensions/openclaw/gateway`). */
const OTTER_SEND = "otter.chat.send";
/** Who the Otter plugin sends as, which `commands.ownerAllowFrom` lists to make it the owner. */
const OTTER_OWNER = "otter:owner";

const holdsAll = (scopes: string[]) => SCOPES.every((scope) => scopes.includes(scope));

function gatewayCode(error: unknown): string {
  return (error as { details?: { code?: string } })?.details?.code ?? "";
}

type Credentials = { token: string; bootstrapToken: string };

type OwnerConfig = { listed: boolean; owners: unknown[]; hash: string };

/**
 * Whether Otter is the gateway's owner (`otter:owner` in `commands.ownerAllowFrom`), and its plugin
 * may brief the agent on Otter's delivery targets (a prompt hook, which OpenClaw runs for a
 * plugin it didn't bundle only once `hooks.allowConversationAccess` says so).
 */
async function ownerConfig(g: Gateway): Promise<OwnerConfig> {
  const { sourceConfig, hash } = await g.client.request<{
    sourceConfig?: {
      commands?: { ownerAllowFrom?: unknown };
      plugins?: { entries?: { otter?: { hooks?: { allowConversationAccess?: unknown } } } };
    };
    hash: string;
  }>("config.get", {});
  const owners = sourceConfig?.commands?.ownerAllowFrom;
  const list = Array.isArray(owners) ? owners : [];
  const briefed = sourceConfig?.plugins?.entries?.otter?.hooks?.allowConversationAccess === true;
  return {
    listed: briefed && list.some((entry) => String(entry).trim() === OTTER_OWNER),
    owners: list,
    hash,
  };
}

/** The gateway's agent a new chat starts on: the one chosen while it's on, else the default, else the first on. */
async function startingAgent(g: Gateway, settings: OpenClawSettings): Promise<string> {
  const off = new Set(settings.disabledAgents);
  if (settings.model && !off.has(settings.model)) return settings.model;
  const { defaultId, agents } = await listAgents(g);
  return [defaultId, ...agents.map((a) => a.id)].find((id) => !off.has(id)) ?? defaultId;
}

async function listAgents(g: Gateway): Promise<{ defaultId: string; agents: GatewayAgent[] }> {
  const result = await g.client.request<{ defaultId?: string; agents?: GatewayAgent[] }>(
    "agents.list",
    {},
  );
  return { defaultId: result.defaultId ?? "main", agents: result.agents ?? [] };
}

/** The gateway's profile for connections it can't tie to a person (every token or device-token client). */
const OWNER_PROFILE_ID = "gateway-owner";

/**
 * Who the gateway takes this device for: a person's profile, or the shared
 * profile. Not whether its turns are the owner's: that's `operator.admin`.
 * Null when the gateway can't say (an older one).
 */
async function whoAmI(g: Gateway): Promise<{ label: string } | null> {
  try {
    const { profile } = await g.client.request<{
      profile: { id: string; displayName: string | null; emails: string[] };
    }>("users.self", {});
    if (profile.id === OWNER_PROFILE_ID)
      return {
        label: profile.displayName
          ? `the gateway's shared profile (${profile.displayName})`
          : "the gateway's shared profile",
      };
    return { label: profile.displayName ?? profile.emails[0] ?? profile.id };
  } catch (error) {
    logger.info("agent", "openclaw users.self failed", { error: String(error) });
    return null;
  }
}

function connectError(error: unknown): string {
  const code = gatewayCode(error);
  if (code === "PAIRING_REQUIRED") return "pairing_required";
  if (code === "CONTROL_UI_ORIGIN_NOT_ALLOWED") return "origin_not_allowed";
  const message = error instanceof Error ? error.message : String(error);
  if (message === "not_configured") return message;
  return /token|unauthori[sz]ed/i.test(message) ? "unauthorized" : "unreachable";
}

const QUIET_MS = 60_000;
const RECONNECT_DELAYS_MS = [1_000, 2_000, 5_000, 10_000, 20_000, 30_000];

type Turn = {
  requestId: string;
  sessionKey: string;
  runId: string;
  /**
   * The runs its steers started: a steer the runtime takes mid-turn joins
   * the run, one it can't runs after it, under its own id. The turn lasts
   * until they're all over.
   */
  steers: Set<string>;
  /**
   * The run handed off with `sessions_yield`: the turn waits for the run
   * its subagents' or background commands' completion starts, which joins it.
   */
  yielded: boolean;
  /** The subagents its run started, each by its label when it has one: what it waits on once it yields. */
  spawned: (string | null)[];
  /** Settling: a run that starts now is the agent's own, not this turn's. */
  ending: boolean;
  /** Its runs that are over. */
  finals: Set<string>;
  gateway: Gateway;
  emit: Emit;
  text: OpenClawText;
  resynced: boolean;
  sessionApprovals: boolean;
  descendants: Map<string, Promise<boolean>>;
  finish: (event: ChatEvent) => void;
};

/** A run the agent started on its own (a completion it was woken for, a cron job) is followed as `run:<id>`. */
const AGENT_RUN = "run:";

const DECISIONS: Record<ApprovalDecision, string> = {
  once: "allow-once",
  session: "allow-once",
  always: "allow-always",
  deny: "deny",
};
const CHOICES: Record<string, ApprovalDecision> = {
  "allow-once": "once",
  "allow-always": "always",
  deny: "deny",
};

function newTurn(requestId: string, sessionKey: string, gateway: Gateway, emit: Emit): Turn {
  return {
    requestId,
    sessionKey,
    runId: requestId.startsWith(AGENT_RUN) ? requestId.slice(AGENT_RUN.length) : requestId,
    steers: new Set(),
    yielded: false,
    spawned: [],
    ending: false,
    finals: new Set(),
    gateway,
    emit,
    text: new OpenClawText(requestId, emit),
    resynced: false,
    sessionApprovals: false,
    descendants: new Map(),
    finish: () => {},
  };
}

const ownsRun = (turn: Turn, runId: unknown) =>
  runId === turn.runId || (typeof runId === "string" && turn.steers.has(runId));

function sendKeyOf(row: Record<string, unknown>): string | undefined {
  const meta = row.__openclaw as
    | { idempotencyKey?: unknown; transport?: { channel?: unknown; messageId?: unknown } }
    | undefined;
  // Sent through the Otter channel, it's kept under the channel's own key; the send's is its message id.
  if (row.role === "user" && meta?.transport?.channel === "otter") {
    const id = meta.transport.messageId;
    return typeof id === "string" ? id : undefined;
  }
  const key = meta?.idempotencyKey ?? row.idempotencyKey;
  return typeof key === "string" ? key.replace(/:user$/, "") : undefined;
}

function pluginOutdated(error: unknown): never {
  throw /unknown method/i.test(String(error))
    ? new Error(
        "To take control, update the Otter plugin on the OpenClaw gateway: openclaw plugins update @otterware/openclaw-otter",
      )
    : error;
}

const NODE_BROWSER_UNSUPPORTED =
  "This chat used a browser on a connected device, not OpenClaw's gateway browser, so it can't be watched live here.";

const EXISTING_CHROME_BROWSER_UNSUPPORTED =
  "Live view isn't available for an existing Chrome session.";
const PLAYWRIGHT_BROWSER_UNSUPPORTED =
  "Live view isn't available because Playwright isn't installed on this OpenClaw gateway.";
const GENERIC_BROWSER_UNSUPPORTED = "Live view isn't available for this browser session.";

function screencastUnsupportedReason(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const err = error as { details?: unknown; cause?: unknown };
  if (err.details && typeof err.details === "object") {
    const reason = (err.details as { reason?: unknown }).reason;
    if (typeof reason === "string" && reason.trim()) return reason.trim();
  }
  return err.cause !== undefined ? screencastUnsupportedReason(err.cause) : undefined;
}

function screencastUnsupportedMessage(error: unknown): string {
  const reason = screencastUnsupportedReason(error);
  const text = `${reason ?? ""} ${String(error ?? "")}`;
  if (/playwright/i.test(text)) return PLAYWRIGHT_BROWSER_UNSUPPORTED;
  if (/existing|chrome|attach/i.test(text)) return EXISTING_CHROME_BROWSER_UNSUPPORTED;
  return GENERIC_BROWSER_UNSUPPORTED;
}

function isScreencastUnsupported(error: unknown): boolean {
  if (!error) return false;
  if (/SCREENCAST_UNSUPPORTED/i.test(String(error))) return true;
  if (typeof error !== "object") return false;
  const err = error as {
    code?: unknown;
    message?: unknown;
    details?: unknown;
    cause?: unknown;
  };
  if (typeof err.code === "string" && /SCREENCAST_UNSUPPORTED/i.test(err.code)) return true;
  if (typeof err.message === "string" && /SCREENCAST_UNSUPPORTED/i.test(err.message)) return true;
  if (err.details !== undefined) {
    try {
      if (/SCREENCAST_UNSUPPORTED/i.test(JSON.stringify(err.details))) return true;
    } catch {
      // Ignore non-serializable details.
    }
  }
  return err.cause !== undefined && isScreencastUnsupported(err.cause);
}

const isOpenClawBrowserTool = (name: unknown) =>
  typeof name === "string" &&
  /^(?:(?:mcp__)?openclaw(?:[-_]browser)?__)?(?:openclaw[._:-])?browser(?:[.:/][\w-]+)?$/i.test(
    name,
  );

const TOOL_CALL_PART_TYPES = new Set(["toolCall", "tool_call", "toolUse", "tool_use"]);

function argsObjectOf(value: unknown): Record<string, unknown> | undefined {
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : undefined;
    } catch {
      return undefined;
    }
  }
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

const CLOSE_BROWSER_ACTIONS = new Set(["close", "close_tab"]);

const TAB_CHANGING_BROWSER_ACTIONS = new Set([
  "open",
  "new_tab",
  "newtab",
  "focus",
  "switch",
  "switch_tab",
  "select_tab",
  "tabs",
  ...CLOSE_BROWSER_ACTIONS,
]);

const isNodeBrowserTarget = (target: unknown, node: unknown): boolean => {
  const explicit = isNonEmptyString(target) ? target.trim().toLowerCase() : undefined;
  return explicit === "node" || (!explicit && isNonEmptyString(node));
};

/**
 * Unwraps an assistant message's tool-call part (including MCP prefixes and OpenClaw's `tool_call`
 * wrapper, matching `openClawStep`) when it invokes OpenClaw's browser tool.
 */
function browserToolCallOf(part: Record<string, unknown>):
  | {
      target: "node" | "host";
      url?: string;
      callId?: string;
      targetId?: string;
      profile?: string;
      changesTab: boolean;
      closesTab: boolean;
    }
  | undefined {
  if (typeof part.type !== "string" || !TOOL_CALL_PART_TYPES.has(part.type)) return undefined;
  let name = typeof part.name === "string" ? part.name : "";
  let args = argsObjectOf(part.arguments ?? part.input);
  for (let depth = 0; depth < 4; depth++) {
    if (/^mcp__openclaw__/i.test(name)) {
      name = name.replace(/^mcp__openclaw__/i, "");
      continue;
    }
    if (/^mcp__openclaw[-_]browser__/i.test(name)) {
      name = name.replace(/^mcp__openclaw[-_]browser__/i, "");
      continue;
    }
    if (name === "tool_call" && typeof args?.id === "string") {
      name = args.id;
      args = argsObjectOf(args.args);
      continue;
    }
    break;
  }
  if (!isOpenClawBrowserTool(name)) return undefined;
  const url =
    typeof args?.targetUrl === "string"
      ? args.targetUrl
      : typeof args?.url === "string"
        ? args.url
        : undefined;
  const actionFromName = name.match(/browser[.:/]([\w-]+)$/i)?.[1];
  const action = (
    isNonEmptyString(args?.action)
      ? args.action
      : isNonEmptyString(actionFromName)
        ? actionFromName
        : undefined
  )
    ?.trim()
    .toLowerCase();
  const rawRequestKind = (args?.request as Record<string, unknown> | undefined)?.kind;
  const requestKind = isNonEmptyString(rawRequestKind)
    ? rawRequestKind.trim().toLowerCase()
    : undefined;
  const closesTab = Boolean(
    (action && CLOSE_BROWSER_ACTIONS.has(action)) || (action === "act" && requestKind === "close"),
  );
  const changesTab = Boolean(closesTab || (action && TAB_CHANGING_BROWSER_ACTIONS.has(action)));
  return {
    target: isNodeBrowserTarget(args?.target, args?.node) ? "node" : "host",
    url,
    callId: isNonEmptyString(part.id) ? part.id : undefined,
    targetId: isNonEmptyString(args?.targetId) ? args.targetId : undefined,
    profile: isNonEmptyString(args?.profile) ? args.profile : undefined,
    changesTab,
    closesTab,
  };
}

export type SessionBrowserTarget =
  | { kind: "host"; targetId: string; profile?: string; url?: string }
  | { kind: "node"; url?: string }
  | { kind: "pending"; url?: string }
  | { kind: "none" };

export type SessionForkMetadata = {
  sessionId?: string;
  createdAt?: number;
  forkedFromParent?: boolean;
  parentSessionKey?: string;
  parentSessionId?: string;
  forkSource?: {
    sessionKey?: string;
    sessionId?: string;
    entryId?: string;
  };
};

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0;

const finiteNumber = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

const rowEntryId = (row: Record<string, unknown>): string | undefined => {
  const id = (row.__openclaw as { id?: unknown } | undefined)?.id ?? row.id;
  return isNonEmptyString(id) ? id : undefined;
};

const rowMessageId = (row: Record<string, unknown>): string | undefined => {
  const meta = row.__openclaw as
    | { messageId?: unknown; transport?: { messageId?: unknown } }
    | undefined;
  const id = meta?.messageId ?? meta?.transport?.messageId ?? row.messageId ?? sendKeyOf(row);
  return isNonEmptyString(id) ? id : undefined;
};

const rowSessionId = (row: Record<string, unknown>): string | undefined => {
  const id = (row.__openclaw as { sessionId?: unknown } | undefined)?.sessionId ?? row.sessionId;
  return isNonEmptyString(id) ? id : undefined;
};

const rowTimestampMs = (row: Record<string, unknown>): number | undefined => {
  const metaTs = finiteNumber(
    (row.__openclaw as { recordTimestampMs?: unknown } | undefined)?.recordTimestampMs,
  );
  if (metaTs !== undefined) return metaTs;
  return finiteNumber(row.timestamp);
};

const isForkMarkerRow = (row: Record<string, unknown>): boolean =>
  (row.__openclaw as { kind?: unknown } | undefined)?.kind === "fork" ||
  row.customType === "openclaw.fork";

const rowToolCallIds = (row: Record<string, unknown>): string[] => {
  const ids: string[] = [];
  if (isNonEmptyString(row.toolCallId)) ids.push(row.toolCallId);
  if (row.role === "assistant" && Array.isArray(row.content)) {
    for (const part of row.content as Record<string, unknown>[]) {
      if (
        typeof part?.type === "string" &&
        TOOL_CALL_PART_TYPES.has(part.type) &&
        isNonEmptyString(part.id)
      ) {
        ids.push(part.id);
      }
    }
  }
  return ids;
};

function rowsShareStrongIdentity(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const aId = rowEntryId(a);
  const bId = rowEntryId(b);
  if (aId && bId && aId === bId) return true;
  const aMsgId = rowMessageId(a);
  const bMsgId = rowMessageId(b);
  if (aMsgId && bMsgId && aMsgId === bMsgId) return true;
  const aCallIds = rowToolCallIds(a);
  if (aCallIds.length > 0) {
    const bCallIds = new Set(rowToolCallIds(b));
    if (aCallIds.some((id) => bCallIds.has(id))) return true;
  }
  const aTs = rowTimestampMs(a);
  const bTs = rowTimestampMs(b);
  return aTs !== undefined && bTs !== undefined && aTs === bTs;
}

function rowsMatchForFork(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  if (a.role !== b.role) return false;
  const aId = rowEntryId(a);
  const bId = rowEntryId(b);
  if (aId && bId) return aId === bId;
  const aMsgId = rowMessageId(a);
  const bMsgId = rowMessageId(b);
  if (aMsgId && bMsgId) return aMsgId === bMsgId;
  if (isNonEmptyString(a.toolCallId) && isNonEmptyString(b.toolCallId)) {
    return a.toolCallId === b.toolCallId;
  }
  const aTs = rowTimestampMs(a);
  const bTs = rowTimestampMs(b);
  if (aTs !== undefined && bTs !== undefined && aTs !== bTs) return false;
  if ((a.toolName ?? null) !== (b.toolName ?? null)) return false;
  const aTab = (a.details as { browserTab?: Record<string, unknown> } | undefined)?.browserTab;
  const bTab = (b.details as { browserTab?: Record<string, unknown> } | undefined)?.browserTab;
  if (aTab || bTab) {
    if (!aTab || !bTab) return false;
    return (
      aTab.targetId === bTab.targetId &&
      aTab.profile === bTab.profile &&
      aTab.target === bTab.target &&
      aTab.url === bTab.url
    );
  }
  try {
    return JSON.stringify(a.content ?? null) === JSON.stringify(b.content ?? null);
  } catch {
    return false;
  }
}

function extractForkMetadata(
  ...sources: Array<Record<string, unknown> | undefined>
): SessionForkMetadata {
  const meta: SessionForkMetadata = {};
  for (const src of sources) {
    if (!src || typeof src !== "object") continue;
    if (!meta.sessionId && isNonEmptyString(src.sessionId)) meta.sessionId = src.sessionId;
    if (meta.createdAt === undefined) {
      meta.createdAt = finiteNumber(src.createdAt) ?? finiteNumber(src.forkedAt);
    }
    if (src.forkedFromParent === true) meta.forkedFromParent = true;
    if (!meta.parentSessionKey && isNonEmptyString(src.parentSessionKey)) {
      meta.parentSessionKey = src.parentSessionKey;
    }
    if (!meta.parentSessionId && isNonEmptyString(src.parentSessionId)) {
      meta.parentSessionId = src.parentSessionId;
    }
    if (!meta.forkSource && src.forkSource && typeof src.forkSource === "object") {
      const fs = src.forkSource as Record<string, unknown>;
      const forkSource: NonNullable<SessionForkMetadata["forkSource"]> = {
        ...(isNonEmptyString(fs.sessionKey) ? { sessionKey: fs.sessionKey } : {}),
        ...(isNonEmptyString(fs.sessionId) ? { sessionId: fs.sessionId } : {}),
        ...(isNonEmptyString(fs.entryId) ? { entryId: fs.entryId } : {}),
      };
      if (Object.keys(forkSource).length > 0) meta.forkSource = forkSource;
    }
  }
  return meta;
}

const isForkMetadata = (meta: SessionForkMetadata): boolean =>
  meta.forkedFromParent === true || Boolean(meta.forkSource);

const forkParentKeyOf = (meta: SessionForkMetadata): string | undefined =>
  meta.forkSource?.sessionKey ?? (meta.forkedFromParent ? meta.parentSessionKey : undefined);

/**
 * Slices a session's transcript to rows written by this session itself, excluding any rows
 * copied from a parent session when the session was forked. For forked sessions, fails closed
 * when no boundary can be established so a fork never inherits control of its parent's live tab.
 */
export function ownSessionRows(
  rows: Record<string, unknown>[],
  meta?: SessionForkMetadata,
  parentRows?: Record<string, unknown>[],
): Record<string, unknown>[] {
  let start = 0;
  let hasExplicitBoundary = false;
  for (let i = 0; i < rows.length; i++) {
    if (isForkMarkerRow(rows[i])) {
      start = i + 1;
      hasExplicitBoundary = true;
    }
  }
  if (!meta || !isForkMetadata(meta)) {
    return start > 0 ? rows.slice(start) : rows;
  }

  const forkEntryId = meta.forkSource?.entryId;
  if (forkEntryId) {
    const idx = rows.findLastIndex((row) => rowEntryId(row) === forkEntryId);
    if (idx >= 0) {
      start = Math.max(start, idx + 1);
      hasExplicitBoundary = true;
    }
  }

  const parentSessionId = meta.forkSource?.sessionId ?? meta.parentSessionId;
  let hasSessionIdEvidence = false;
  if (meta.sessionId || parentSessionId) {
    for (let i = 0; i < rows.length; i++) {
      const sid = rowSessionId(rows[i]);
      if (!sid) continue;
      hasSessionIdEvidence = true;
      if (
        (parentSessionId && sid === parentSessionId) ||
        (meta.sessionId && sid !== meta.sessionId)
      ) {
        start = Math.max(start, i + 1);
      }
    }
  }

  let hasParentBoundary = false;
  if (Array.isArray(parentRows) && parentRows.length > 0) {
    const parentIds = new Set(parentRows.map(rowEntryId).filter((id): id is string => Boolean(id)));
    const parentMessageIds = new Set(
      parentRows.map(rowMessageId).filter((id): id is string => Boolean(id)),
    );
    const parentCallIds = new Set(parentRows.flatMap(rowToolCallIds));
    let prefix = 0;
    while (
      prefix < rows.length &&
      prefix < parentRows.length &&
      rowsMatchForFork(rows[prefix], parentRows[prefix])
    ) {
      prefix += 1;
    }
    const prefixHasStrongMatch =
      prefix > 0 &&
      rows.slice(0, prefix).some((row, idx) => rowsShareStrongIdentity(row, parentRows[idx]));
    if (prefixHasStrongMatch) {
      start = Math.max(start, prefix);
      hasParentBoundary = true;
    } else {
      for (let k = 1; k < rows.length; k++) {
        if (!rowsMatchForFork(rows[k], parentRows[0])) continue;
        let matched = 0;
        while (
          k + matched < rows.length &&
          matched < parentRows.length &&
          rowsMatchForFork(rows[k + matched], parentRows[matched])
        ) {
          matched += 1;
        }
        const hasStrongMatch = rows
          .slice(k, k + matched)
          .some((row, idx) => rowsShareStrongIdentity(row, parentRows[idx]));
        if (hasStrongMatch) {
          start = Math.max(start, k + matched);
          hasParentBoundary = true;
          break;
        }
      }
    }
    for (let i = start; i < rows.length; i++) {
      const id = rowEntryId(rows[i]);
      const msgId = rowMessageId(rows[i]);
      const callIds = rowToolCallIds(rows[i]);
      if (
        (id && parentIds.has(id)) ||
        (msgId && parentMessageIds.has(msgId)) ||
        callIds.some((callId) => parentCallIds.has(callId))
      ) {
        start = i + 1;
        hasParentBoundary = true;
      }
    }
  }

  let hasTimestampEvidence = false;
  if (meta.createdAt !== undefined) {
    for (let i = 0; i < rows.length; i++) {
      const ts = rowTimestampMs(rows[i]);
      if (ts !== undefined) {
        hasTimestampEvidence = true;
        if (ts < meta.createdAt) {
          start = Math.max(start, i + 1);
        }
      }
    }
  }

  if (hasExplicitBoundary || hasParentBoundary) {
    return rows.slice(start);
  }

  if (hasTimestampEvidence && meta.createdAt !== undefined) {
    let provenStart = start;
    while (provenStart < rows.length) {
      const ts = rowTimestampMs(rows[provenStart]);
      const sid = rowSessionId(rows[provenStart]);
      if (
        (ts !== undefined && ts >= meta.createdAt) ||
        (meta.sessionId && sid === meta.sessionId)
      ) {
        break;
      }
      provenStart += 1;
    }
    return rows.slice(provenStart);
  }

  if (hasSessionIdEvidence && meta.sessionId) {
    let provenStart = start;
    while (provenStart < rows.length && rowSessionId(rows[provenStart]) !== meta.sessionId) {
      provenStart += 1;
    }
    return rows.slice(provenStart);
  }

  return [];
}

const isToolResultError = (row: Record<string, unknown>): boolean => {
  if (row.isError === true) return true;
  const details = row.details as { ok?: unknown; error?: unknown } | undefined;
  return details?.ok === false || isNonEmptyString(details?.error);
};

type BrowserToolCallRecord = NonNullable<ReturnType<typeof browserToolCallOf>> & {
  assistantRowIdx: number;
  resolved: boolean;
};

/**
 * Resolves a session's latest browser target from its history: correlates tool calls with results,
 * tracks closed tabs so a closed target is never re-requested, and checks unresolved calls at or
 * after the latest resolved batch before returning an earlier or sibling open tab.
 */
export function sessionBrowserTargetOf(rows: Record<string, unknown>[]): SessionBrowserTarget {
  const allCalls: BrowserToolCallRecord[] = [];
  const callsById = new Map<string, BrowserToolCallRecord>();
  const pendingAnonymousCalls: BrowserToolCallRecord[] = [];
  const matchedCallByResultRow = new Map<number, BrowserToolCallRecord>();

  // Pass 1: Correlate assistant browser tool calls with their toolResult rows.
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (row.role === "assistant" && Array.isArray(row.content)) {
      const parts = row.content as Record<string, unknown>[];
      for (let j = 0; j < parts.length; j++) {
        const call = browserToolCallOf(parts[j]);
        if (!call) continue;
        const record: BrowserToolCallRecord = { ...call, assistantRowIdx: i, resolved: false };
        allCalls.push(record);
        if (call.callId) callsById.set(call.callId, record);
        else pendingAnonymousCalls.push(record);
      }
      continue;
    }
    const tab = (row.details as { browserTab?: Record<string, unknown> } | undefined)?.browserTab;
    if (row.role === "toolResult" || tab) {
      let matched: BrowserToolCallRecord | undefined;
      if (isNonEmptyString(row.toolCallId)) {
        matched = callsById.get(row.toolCallId);
      } else if (isOpenClawBrowserTool(row.toolName) || tab) {
        matched = pendingAnonymousCalls.shift();
      }
      if (matched) {
        matched.resolved = true;
        matchedCallByResultRow.set(i, matched);
      }
    }
  }

  // Pass 2: Track open vs closed host tabs and the latest resolved target / assistant batch.
  const openHostTabs: Array<{ targetId: string; profile?: string; url?: string }> = [];
  const closedTargets = new Set<string>();
  let latestResolved: { kind: "none" } | { kind: "host" } | { kind: "node"; url?: string } = {
    kind: "none",
  };
  let latestResolvedBatchIdx = -1;

  const markBatchResolved = (rowIdx: number, matched?: BrowserToolCallRecord) => {
    const batchIdx = matched ? matched.assistantRowIdx : rowIdx;
    if (batchIdx > latestResolvedBatchIdx) latestResolvedBatchIdx = batchIdx;
  };

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const matched = matchedCallByResultRow.get(i);
    const tab = (row.details as { browserTab?: Record<string, unknown> } | undefined)?.browserTab;
    const isNodeTab = isNodeBrowserTarget(tab?.target, tab?.node);

    if (matched) {
      markBatchResolved(i, matched);
    }

    if (matched?.closesTab && matched.target === "host" && !isToolResultError(row)) {
      const resultTargetId = isNonEmptyString(
        (row.details as { targetId?: unknown } | undefined)?.targetId,
      )
        ? ((row.details as { targetId: string }).targetId as string)
        : typeof tab?.targetId === "string" && !isNodeTab
          ? tab.targetId
          : undefined;
      const closedId =
        resultTargetId ??
        matched.targetId ??
        (matched.profile
          ? openHostTabs.findLast((t) => t.profile === matched.profile)?.targetId
          : undefined) ??
        openHostTabs.at(-1)?.targetId;
      if (closedId) {
        closedTargets.add(closedId);
        const existingIdx = openHostTabs.findIndex((t) => t.targetId === closedId);
        if (existingIdx >= 0) openHostTabs.splice(existingIdx, 1);
      }
      if (openHostTabs.length === 0 && latestResolved.kind === "host") {
        latestResolved = { kind: "none" };
      }
      continue;
    }

    if (isNodeTab || (!tab && matched?.target === "node")) {
      markBatchResolved(i, matched);
      latestResolved = {
        kind: "node",
        url: typeof tab?.url === "string" ? tab.url : matched?.url,
      };
      continue;
    }

    if (typeof tab?.targetId === "string") {
      markBatchResolved(i, matched);
      const entry = {
        targetId: tab.targetId,
        profile: typeof tab.profile === "string" ? tab.profile : undefined,
        url: typeof tab.url === "string" ? tab.url : undefined,
      };
      closedTargets.delete(entry.targetId);
      const existingIdx = openHostTabs.findIndex((t) => t.targetId === entry.targetId);
      if (existingIdx >= 0) openHostTabs.splice(existingIdx, 1);
      openHostTabs.push(entry);
      latestResolved = { kind: "host" };
    }
  }

  // Pass 3: Check unresolved browser calls at or after the latest resolved batch before
  // selecting an earlier or sibling resolved tab.
  let seenHostCall = false;
  let seenTabChangingHostCall = false;
  let pendingUrl: string | undefined;
  let pendingTabChangingUrl: string | undefined;
  const unresolvedHostCalls: BrowserToolCallRecord[] = [];
  for (let i = allCalls.length - 1; i >= 0; i--) {
    const call = allCalls[i];
    if (call.resolved || call.assistantRowIdx < latestResolvedBatchIdx) continue;
    if (call.target === "node") {
      const url = pendingTabChangingUrl ?? pendingUrl;
      return seenHostCall
        ? { kind: "pending", ...(url ? { url } : {}) }
        : { kind: "node", url: call.url };
    }
    if (!seenHostCall && call.url) pendingUrl = call.url;
    if (call.changesTab) {
      seenTabChangingHostCall = true;
      if (!pendingTabChangingUrl && call.url) pendingTabChangingUrl = call.url;
    }
    seenHostCall = true;
    unresolvedHostCalls.push(call);
  }
  const resolvedPendingUrl = pendingTabChangingUrl ?? pendingUrl;

  if (latestResolved.kind === "node") {
    return seenHostCall
      ? { kind: "pending", ...(resolvedPendingUrl ? { url: resolvedPendingUrl } : {}) }
      : { kind: "node", url: latestResolved.url };
  }

  const activeHostTab = openHostTabs.findLast((t) => !closedTargets.has(t.targetId));
  if (latestResolved.kind === "host" && activeHostTab) {
    const switchesTab =
      seenTabChangingHostCall ||
      unresolvedHostCalls.some(
        (call) =>
          (call.targetId !== undefined && call.targetId !== activeHostTab.targetId) ||
          (call.profile !== undefined &&
            activeHostTab.profile !== undefined &&
            call.profile !== activeHostTab.profile),
      );
    if (switchesTab) {
      return { kind: "pending", ...(resolvedPendingUrl ? { url: resolvedPendingUrl } : {}) };
    }
    return {
      kind: "host",
      targetId: activeHostTab.targetId,
      profile: activeHostTab.profile,
      url: activeHostTab.url,
    };
  }

  return seenHostCall
    ? { kind: "pending", ...(resolvedPendingUrl ? { url: resolvedPendingUrl } : {}) }
    : { kind: "none" };
}

/** The tab the session's agent browsed in last, as its browser tool reported it. */
export function browserTabOf(
  rows: Record<string, unknown>[],
): { targetId: string; profile?: string; url?: string } | undefined {
  for (let i = rows.length - 1; i >= 0; i--) {
    const tab = (rows[i].details as { browserTab?: Record<string, unknown> } | undefined)
      ?.browserTab;
    if (typeof tab?.targetId === "string" && !isNodeBrowserTarget(tab.target, tab.node))
      return {
        targetId: tab.targetId,
        profile: typeof tab.profile === "string" ? tab.profile : undefined,
        url: typeof tab.url === "string" ? tab.url : undefined,
      };
  }
}

/** The latest paired-node / attached desktop browser target when it is the session's active target. */
export function nodeBrowserTabOf(rows: Record<string, unknown>[]): { url?: string } | undefined {
  const target = sessionBrowserTargetOf(rows);
  return target.kind === "node" ? { url: target.url } : undefined;
}

/**
 * A message you sent. OpenClaw also writes what wakes the agent as the user's (a hook's
 * failure, a finished command); those are the gateway's, not yours.
 */
const isYours = (row: Record<string, unknown>) =>
  row.role === "user" &&
  (row.provenance as { kind?: unknown } | undefined)?.kind !== "internal_system";

/** The entry `sessions.fork` takes for one of your messages. */
export function forkEntry(rows: Record<string, unknown>[], at: ForkPoint): string | undefined {
  const sent = rows.filter(isYours);
  const row =
    (at.requestId && sent.findLast((m) => sendKeyOf(m) === at.requestId)) ||
    sent[sent.length - 1 - at.fromEnd];
  const id = (row?.__openclaw as { id?: unknown } | undefined)?.id;
  return typeof id === "string" ? id : undefined;
}

/** Tools the chat doesn't show as steps: a yield is the turn waiting, not something it did. */
const UNSHOWN_TOOLS = new Set(["sessions_yield"]);

const COMPACTION: ToolStep = { kind: "tool", title: "Compacting context", compaction: true };

/** The row a compaction leaves in the session: OpenClaw's own, or Codex's. */
const isCompaction = (row: Record<string, unknown>) =>
  (row.__openclaw as { kind?: unknown } | undefined)?.kind === "compaction" ||
  row.customType === "openclaw.context-compaction";

/** A compaction is known by its item, the same in its events and its row. */
const compactionId = (item: unknown) => `compaction:${String(item)}`;

export function transcript(messages: Record<string, unknown>[]): ChatSessionMessage[] {
  const unshown = new Set(
    messages.flatMap((m) => {
      const meta = m.__openclaw as { toolOutput?: { source?: string } } | undefined;
      if (m.role === "toolResult" && meta?.toolOutput?.source === "provider-response")
        return [m.toolCallId];
      if (m.role !== "assistant" || !Array.isArray(m.content)) return [];
      return (m.content as Record<string, unknown>[])
        .filter((part) => part.type === "toolCall" && UNSHOWN_TOOLS.has(String(part.name)))
        .map((part) => part.id);
    }),
  );
  return messages.flatMap((m): ChatSessionMessage[] => {
    if (isCompaction(m)) return [{ role: "assistant", text: "", toolCalls: [COMPACTION] }];
    if (m.role === "user") return isYours(m) ? [{ role: "user", text: textOf(m) }] : [];
    if (m.role === "toolResult")
      return unshown.has(m.toolCallId)
        ? []
        : [{ role: "tool", text: textOf(m), toolName: String(m.toolName ?? "") }];
    if (m.role !== "assistant") return [];
    const toolCalls = (Array.isArray(m.content) ? (m.content as Record<string, unknown>[]) : [])
      .filter((part) => part.type === "toolCall" && !unshown.has(part.id))
      .map((part) => openClawStep(String(part.name ?? "tool"), part.arguments));
    const text = isDelivery(m) ? withoutInspectLink(textOf(m)) : textOf(m);
    if (!text && toolCalls.length === 0) return [];
    return [{ role: "assistant", text, ...(toolCalls.length > 0 ? { toolCalls } : {}) }];
  });
}

const MAX_TOOL_OUTPUT = 20_000;

/** A tool result's text (a `tool` event's `result`, or a transcript row). */
export function toolOutput(result: unknown): string {
  const text = (typeof result === "string" ? result : textOf(result)).trim();
  return text.length > MAX_TOOL_OUTPUT ? `${text.slice(0, MAX_TOOL_OUTPUT)}…` : text;
}

/** What OpenClaw wrote into a session as delivered to a channel (a cron job's announce, the message tool), not by a run. */
const DELIVERED_MODELS = new Set(["delivery-mirror", "automation-result"]);

/** A row's run; a delivery, which no run wrote, is a run of its own: `delivery:<row id>`. */
const runOf = (row: Record<string, unknown>) => {
  const meta = row.__openclaw as { runId?: unknown; id?: unknown } | undefined;
  if (meta?.runId !== undefined) return meta.runId;
  if (row.role === "assistant" && DELIVERED_MODELS.has(String(row.model)) && meta?.id)
    return `delivery:${String(meta.id)}`;
  return undefined;
};

const isDelivery = (row: Record<string, unknown>) => String(runOf(row)).startsWith("delivery:");

/** What was said in a call, which no run wrote: the chat has it from the call itself. */
const isSpoken = (row: Record<string, unknown>) =>
  String((row.__openclaw as { id?: unknown } | undefined)?.id).startsWith("voice:");

/** A cron job's announce ends with a link to the run in the gateway's own UI, which needs its own login. */
const withoutInspectLink = (text: string) =>
  text.replace(/\n+Inspect: https?:\/\/\S+\/cron\/\S+\s*$/, "");

/** How far back a device that has no chat yet for a session the gateway delivered to shows what it delivered. */
const DELIVERED_BACKLOG_MS = 24 * 60 * 60 * 1000;
const DELIVERY_WRITTEN_MS = 3000;
/** How long a watched chat's changes settle before it's caught up on. */
const CHANGE_SETTLE_MS = 1000;

/** Whether the rows end with an accepted `sessions_yield`: the run's continuation hasn't come yet. */
export function waitingOnYield(rows: Record<string, unknown>[]): boolean {
  const at = rows.findLastIndex(
    (m) =>
      m.role === "toolResult" && m.toolName === "sessions_yield" && /"yielded"/.test(textOf(m)),
  );
  if (at < 0) return false;
  const run = runOf(rows[at]);
  return rows.slice(at + 1).every((m) => m.role === "assistant" && runOf(m) === run && !textOf(m));
}

type RunState = {
  found: boolean;
  messages: ChatSessionMessage[];
  /** Runs going in the session: the turn's, or (while it waits on a yield) its continuation. */
  active: string[];
  waiting: boolean;
  spawned: (string | null)[];
};

/** A subagent a tool call starts, by its label when it has one. */
const spawnedBy = (name: unknown, args: unknown): (string | null)[] => {
  if (name !== "sessions_spawn") return [];
  const label = (args as { label?: unknown } | undefined)?.label;
  return [typeof label === "string" && label ? label : null];
};

/** The subagents the last run in the rows started: what a turn that yielded there waits on. */
export function spawnedIn(rows: Record<string, unknown>[]): (string | null)[] {
  const run = rows.length > 0 ? runOf(rows[rows.length - 1]) : undefined;
  return rows
    .filter((m) => m.role === "assistant" && runOf(m) === run && Array.isArray(m.content))
    .flatMap((m) => m.content as Record<string, unknown>[])
    .filter((part) => part.type === "toolCall")
    .flatMap((part) => spawnedBy(part.name, part.arguments));
}

/** The turn starts or stops waiting on a yield: the chat says so, with what it waits on. */
function waitOn(turn: Turn, waiting: boolean, spawned = turn.spawned): void {
  if (waiting === turn.yielded) return;
  turn.yielded = waiting;
  turn.emit({ requestId: turn.requestId, type: "waiting", subagents: waiting ? spawned : null });
}

/**
 * Rows grouped by run into what each turn showed: a run that starts after one
 * that yielded is its continuation, one after a message sent mid-turn (a
 * steer) that message's run; any other is a turn of its own. A message sent
 * after a yield starts a turn of its own, as it does in the chat.
 */
export function runChains(rows: Record<string, unknown>[]): Record<string, unknown>[][] {
  const chains: Record<string, unknown>[][] = [];
  let run: unknown;
  let steered = false;
  let last: Record<string, unknown>[] | undefined;
  for (const row of rows) {
    if (isSpoken(row)) continue;
    // A delivery is a turn of its own that leaves the runs around it as they were.
    if (isDelivery(row)) {
      chains.push([row]);
      continue;
    }
    const id = runOf(row) ?? run;
    const sentAfterYield = row.role === "user" && last !== undefined && waitingOnYield(last);
    if (!last || sentAfterYield || (id !== run && !steered && !waitingOnYield(last))) {
      last = [row];
      chains.push(last);
    } else last.push(row);
    if (row.role === "user") steered = true;
    else if (id !== run) steered = false;
    run = id;
  }
  return chains;
}

/** A turn's rows: from its message (or a run the agent started, its first row), its chain. */
export function turnRows(
  rows: Record<string, unknown>[],
  requestId: string,
  runId: string,
): Record<string, unknown>[] | null {
  const start = requestId.startsWith(AGENT_RUN)
    ? rows.findIndex((m) => runOf(m) === runId)
    : rows.findLastIndex((m) => m.role === "user" && sendKeyOf(m) === requestId) + 1;
  if (requestId.startsWith(AGENT_RUN) ? start < 0 : start === 0) return null;
  return runChains(rows.slice(start))[0] ?? [];
}

async function runState(turn: Turn): Promise<RunState> {
  const result = await turn.gateway.client.request<{
    messages?: Record<string, unknown>[];
    sessionInfo?: { hasActiveRun?: boolean; activeRunIds?: string[] };
  }>("chat.history", { sessionKey: turn.sessionKey, limit: 200 });
  const all = result.messages ?? [];
  const rows = turnRows(all, turn.requestId, turn.runId);
  const info = result.sessionInfo ?? {};
  // A continuation joins the chain: anything after it (a message sent since) ends the wait.
  const last = rows?.at(-1);
  const waiting =
    rows && last ? waitingOnYield(rows) && all.findLast((m) => !isDelivery(m)) === last : false;
  const chain = new Set((rows ?? []).map(runOf));
  const ids = info.activeRunIds ?? (info.hasActiveRun ? [turn.runId] : []);
  return {
    found: rows !== null,
    messages: rows ? transcript(rows) : [],
    // While it waits on a yield, the run that starts is its continuation.
    active: ids.filter((id) => ownsRun(turn, id) || chain.has(id) || waiting),
    waiting,
    spawned: rows ? spawnedIn(rows) : [],
  };
}

async function sessionName(turn: Turn, key: string): Promise<string> {
  const { session } = await turn.gateway.client
    .request<{ session?: Record<string, unknown> }>("sessions.describe", { key })
    .catch(() => ({ session: undefined }));
  const name = session?.label ?? session?.displayName ?? session?.derivedTitle;
  return typeof name === "string" && name ? name : "a subagent";
}

function descends(turn: Turn, key: string): Promise<boolean> {
  let known = turn.descendants.get(key);
  if (!known) {
    known = (async () => {
      let current = key;
      for (let depth = 0; depth < 8; depth++) {
        const { session } = await turn.gateway.client.request<{
          session?: { parentSessionKey?: unknown; spawnedBy?: unknown };
        }>("sessions.describe", { key: current });
        const parent = session?.parentSessionKey ?? session?.spawnedBy;
        if (typeof parent !== "string" || !parent) return false;
        if (parent === turn.sessionKey) return true;
        current = parent;
      }
      return false;
    })().catch(() => false);
    turn.descendants.set(key, known);
  }
  return known;
}

function catchUp(turn: Turn, state: RunState): void {
  turn.resynced = true;
  if (state.found)
    turn.emit({ requestId: turn.requestId, type: "transcript", messages: state.messages });
  turn.text.replay();
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Watching = {
  settings: OpenClawSettings;
  sessions: Map<string, number>;
  /** Where each chat's session was last read up to (`cursorOf`). */
  cursors: Map<string, string>;
  started: (run: AgentRun) => void;
  read?: (sessionKey: string, cursor: string) => void;
};

/** Keeps the latest ids only: the app runs for weeks. */
function remember(ids: Set<string>, id: string): void {
  ids.add(id);
  if (ids.size > 5_000) ids.delete(ids.values().next().value!);
}

/**
 * The gateway titles only its own apps' chats (`dashboard:`, `ios-`, `node-`
 * keys) with its model; ours ask the same model.
 */
async function writeTitle(g: Gateway, sessionKey: string, message: string) {
  const { title } = await g.client.request<{ title?: string | null }>(
    "sessions.title.prepare",
    {
      agentId: sessionKey.split(":")[1],
      message: message.slice(0, 1000),
    },
    { timeoutMs: 90_000 },
  );
  return title || null;
}

/** The session's label, so the gateway's screens show the title too; labels are unique there. */
async function keepTitle(g: Gateway, sessionKey: string, title: string): Promise<void> {
  try {
    await g.client.request("sessions.patch", { key: sessionKey, label: title });
  } catch (error) {
    logger.info("agent", "openclaw label failed", { error: String(error) });
  }
}

async function nameSession(
  g: Gateway,
  sessionKey: string,
  message: string,
  named: (title: string) => void,
): Promise<void> {
  try {
    const title = await writeTitle(g, sessionKey, message);
    if (!title) return;
    named(title);
    await keepTitle(g, sessionKey, title);
  } catch (error) {
    logger.info("agent", "openclaw title failed", { error: String(error) });
  }
}

const seqOf = (m: Record<string, unknown>) =>
  Number((m.__openclaw as { seq?: unknown } | undefined)?.seq);

/**
 * Where a session is read up to: its transcript (a reset starts another) and the last row's
 * number in it, as the gateway numbers them.
 */
export function cursorOf(
  sessionId: string | undefined,
  rows: Record<string, unknown>[],
): string | undefined {
  const seq = rows.map(seqOf).findLast(Number.isFinite);
  return sessionId && seq !== undefined ? `${sessionId}:${seq}` : undefined;
}

/** The rows written after `cursor`: all of them in a transcript other than the one it was in. */
export function rowsAfter(
  rows: Record<string, unknown>[],
  cursor: string,
  sessionId: string | undefined,
): Record<string, unknown>[] {
  const split = cursor.lastIndexOf(":");
  if (cursor.slice(0, split) !== sessionId) return rows;
  const seq = Number(cursor.slice(split + 1));
  return rows.slice(rows.findLastIndex((m) => seqOf(m) <= seq) + 1);
}

/**
 * The runs in what was written to a session since it was last read that no message started:
 * what was delivered (wherever it falls), and runs of the agent's own after the last message.
 * A run whose start was read before continues it.
 */
function newRuns(
  lastRun: Map<string, Record<string, unknown> | undefined>,
  sessionKey: string,
  history: Record<string, unknown>[],
  rows: Record<string, unknown>[],
  active: string[] = [],
): string[] {
  const before = lastRun.get(sessionKey);
  const continued = before ? runOf(before) : undefined;
  if (rows.length > 0)
    lastRun.set(
      sessionKey,
      rows.findLast((m) => runOf(m) !== undefined && !isDelivery(m)) ?? before,
    );
  // A continuation can be after the cursor while the yield that started it is before it.
  const chains = runChains(history);
  const continuations = new Set<string>();
  for (const chain of chains) {
    const ids = chain.map(runOf).filter((id): id is string => typeof id === "string");
    for (const id of ids) if (id !== ids[0]) continuations.add(id);
  }
  const last = chains.findLast((chain) => !isDelivery(chain[0]));
  if (last && waitingOnYield(last)) {
    const written = new Set(history.map(runOf));
    for (const id of active) if (!written.has(id)) continuations.add(id);
  }
  const runs = agentRunsSince(rows, 0, active).filter(
    (id) => id !== continued && !continuations.has(id),
  );
  for (const id of deliveredSince(rows, 0)) if (!runs.includes(id)) runs.push(id);
  return runs;
}

/** Deliveries written after `since`. */
function deliveredSince(rows: Record<string, unknown>[], since: number): string[] {
  return rows.flatMap((m) => {
    if (!isDelivery(m) || !transcript([m]).some((t) => t.role === "assistant")) return [];
    const at = Number((m.__openclaw as { recordTimestampMs?: unknown })?.recordTimestampMs);
    return at > since ? [String(runOf(m))] : [];
  });
}

/**
 * The last run that shows something and has ended (runs still going are followed on their own), or
 * delivery when `deliveries` is true.
 */
export function lastShownRun(
  rows: Record<string, unknown>[],
  { deliveries = true, active = [] }: { deliveries?: boolean; active?: string[] } = {},
): string | undefined {
  const going = new Set(active);
  const chain = runChains(rows).findLast(
    (c) =>
      (deliveries || !c.every(isDelivery)) &&
      !c.some((m) => going.has(String(runOf(m)))) &&
      transcript(c).some((m) => m.role === "assistant"),
  );
  return chain?.map(runOf).find((id): id is string => typeof id === "string");
}

const agentOf = (sessionKey: string) => sessionKey.split(":")[1] ?? "";

/** What the gateway calls a session, for a chat it starts. */
function sessionTitle(row: Record<string, unknown>): string | undefined {
  for (const field of ["displayName", "label", "derivedTitle"])
    if (typeof row[field] === "string" && row[field]) return row[field] as string;
  return undefined;
}

const shortDate = (at: number) =>
  new Date(at).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });

type Job = { name?: string; schedule?: string } | null;
const JOB_CACHE_MS = 10 * 60 * 1000;

/** An automation's schedule as the gateway keeps it, short. */
export function scheduleText(schedule: Record<string, unknown>): string | undefined {
  if (schedule.kind === "cron" && typeof schedule.expr === "string")
    return typeof schedule.tz === "string" ? `${schedule.expr} (${schedule.tz})` : schedule.expr;
  if (schedule.kind === "every" && typeof schedule.everyMs === "number") {
    const minutes = Math.round(schedule.everyMs / 60_000);
    return minutes >= 60 && minutes % 60 === 0
      ? `Every ${minutes / 60}h`
      : minutes >= 1
        ? `Every ${minutes}m`
        : `Every ${Math.round(schedule.everyMs / 1000)}s`;
  }
  if (schedule.kind === "at") return "Once";
  return undefined;
}

/** When a delivery (`delivery:<row id>`) was written; nothing for a run. */
function deliveredAt(
  rows: Record<string, unknown>[] | undefined,
  runId: string,
): number | undefined {
  if (!runId.startsWith("delivery:")) return undefined;
  const row = rows?.find((m) => runOf(m) === runId);
  const at = Number(
    (row?.__openclaw as { recordTimestampMs?: unknown } | undefined)?.recordTimestampMs,
  );
  return Number.isFinite(at) ? at : undefined;
}

/** The gateway's agents' names (an agent's identity: Rowan), by id. */
async function agentNames(g: Gateway): Promise<Map<string, string>> {
  const { agents } = await g.client
    .request<{ agents?: { id: string; name?: string; identity?: { name?: string } }[] }>(
      "agents.list",
      {},
    )
    .catch(() => ({ agents: [] }));
  return new Map(
    (agents ?? []).flatMap((a) => {
      const name = a.identity?.name ?? a.name;
      return name ? [[a.id, name] as const] : [];
    }),
  );
}

/**
 * Runs the agent started after the last message sent to the session (not that
 * message's run or its continuations): those since `since` that have something
 * to show, and those going now, written or not.
 */
export function agentRunsSince(
  rows: Record<string, unknown>[],
  since: number,
  active: string[] = [],
): string[] {
  const sent = rows.findLastIndex((m) => m.role === "user" && sendKeyOf(m));
  const chains = runChains(rows.slice(sent + 1));
  const own = sent < 0 ? undefined : sendKeyOf(rows[sent]);
  const written = chains.flatMap((chain) => {
    const run = runOf(chain[0]);
    if (typeof run !== "string" || run === own) return [];
    const at = Number((chain[0].__openclaw as { recordTimestampMs?: unknown })?.recordTimestampMs);
    const shown = transcript(chain).some((m) => m.role === "assistant");
    const going = chain.some((m) => active.includes(runOf(m) as string));
    return going || (at > since && shown) ? [run] : [];
  });
  const known = new Set(rows.map(runOf));
  const lastRun = chains.findLast((chain) => !isDelivery(chain[0]));
  const continuing = lastRun !== undefined && waitingOnYield(lastRun);
  const unwritten = active.filter((id) => !known.has(id) && id !== own && !continuing);
  return [...written, ...unwritten];
}

/**
 * Sends through the Otter channel when the gateway has it and lists it as an owner, so the run
 * is a channel owner's; else `chat.send`. Neither run may change an automation another chat
 * made: OpenClaw allows that only to channels it ships or installs from its catalog
 * (`update_scheduled_task` does it instead). The plugin refuses (`otter_not_owner`) before
 * anything runs, so falling back never sends twice. A steer goes the same way as its turn: the
 * gateway refuses to steer a run with another sender's authority, and queues it as a turn of
 * its own, without the owner's.
 */
async function sendAsOwner(
  g: Gateway,
  send: {
    sessionKey: string;
    message: string;
    idempotencyKey: string;
    attachments?: unknown[];
    queueMode?: "steer";
  },
  device: string,
): Promise<{ runId?: string }> {
  if (g.methods.includes(OTTER_SEND) && holdsAll(g.scopes)) {
    try {
      // From this device: the run's calls to Otter's tools come here first.
      return await g.client.request<{ runId?: string }>(
        OTTER_SEND,
        { ...send, device },
        {
          timeoutMs: FILE_TIMEOUT_MS,
        },
      );
    } catch (error) {
      if (!/otter_not_owner/.test(String(error))) throw error;
    }
  }
  return g.client.request<{ runId?: string }>("chat.send", send, { timeoutMs: FILE_TIMEOUT_MS });
}

const CONNECT_PROBLEMS: Record<string, string> = {
  not_configured: "Connect your gateway in Settings → Agents.",
  pairing_required: "Approve this device on your gateway, in Settings → Agents.",
  origin_not_allowed: "Your gateway doesn't accept Otter yet: see Settings → Agents.",
  unauthorized: "Your gateway didn't accept Otter's token: reconnect in Settings → Agents.",
  unreachable: "Can't reach your gateway.",
};

const talkGateway = (g: Gateway): TalkGateway => ({
  connection: g.client,
  request: (method, params, options) => g.client.request(method, params, options),
  detaches: g.capabilities.includes("talk-session-close-disposition"),
});

export type OpenClawProvider = ChatProvider<OpenClawSettings> & {
  /** Connects to `url` with new credentials: nothing goes on reaching the gateway it had. */
  connect(url: string, auth: { token: string } | { bootstrapToken: string }): Promise<void>;
  allowFullAccess(settings: OpenClawSettings, changed: () => void): Promise<void>;
  allowOwner(settings: OpenClawSettings): Promise<void>;
  /** Null without full access, which changing them needs. */
  models(settings: OpenClawSettings): Promise<OpenClawModels | null>;
  /** Changes the gateway's defaults (agentId null), or one of its agents. */
  change(settings: OpenClawSettings, agentId: string | null, change: OpenClawChange): Promise<void>;
};

/**
 * One OpenClaw gateway you added: this device pairs with it as a device of its own (its own key
 * and token, in the agent's secrets), and its connection, runs, watchers and calls are its own.
 */
export function createOpenClaw({ id, secrets, recheck }: AgentContext): OpenClawProvider {
  let identity: Promise<GatewayBrowserDeviceIdentity> | null = null;

  /** A saved JSON value; one that doesn't parse is absent, and the device pairs again. */
  async function saved<T>(name: string): Promise<T | null> {
    try {
      return JSON.parse((await secrets.get(name)) || "null") as T | null;
    } catch {
      return null;
    }
  }

  function deviceIdentity(): Promise<GatewayBrowserDeviceIdentity> {
    identity ??= (async () => {
      let jwk = await saved<JsonWebKey>("device-key");
      if (!jwk) {
        const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
          "sign",
          "verify",
        ])) as CryptoKeyPair;
        jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
        await secrets.set("device-key", JSON.stringify(jwk));
      }
      const key = await crypto.subtle.importKey("jwk", jwk, { name: "Ed25519" }, false, ["sign"]);
      const publicKey = jwk.x ?? "";
      const raw = Uint8Array.from(atob(publicKey.replace(/-/g, "+").replace(/_/g, "/")), (c) =>
        c.charCodeAt(0),
      );
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", raw));
      return {
        deviceId: Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join(""),
        publicKey,
        sign: async (payload: string) =>
          base64url(
            new Uint8Array(
              await crypto.subtle.sign({ name: "Ed25519" }, key, new TextEncoder().encode(payload)),
            ),
          ),
      };
    })();
    return identity;
  }

  const lifecycle = new GatewayBrowserDeviceAuthLifecycle({
    loadIdentity: deviceIdentity,
    tokenStore: {
      load: () => saved("device-token"),
      store: ({ token, scopes }) => secrets.set("device-token", JSON.stringify({ token, scopes })),
      clear: () => secrets.delete("device-token"),
    },
  });

  let pairingRequest: string | null = null;

  let fullAccess: boolean | null = null;
  let fullAccessRequest: string | null = null;
  let fullAccessChanged = () => {};

  let current: { url: string; ready: Promise<Gateway> } | null = null;
  let stopWakeWatch: (() => void) | null = null;
  /**
   * The last status check couldn't reach the gateway (the phone was just back from the
   * background, the network changing): the next connection checks it again, as nothing else would.
   */
  let checkFailed = false;
  /** Connections reset for new credentials: what was retrying for the old ones stops. */
  let resets = 0;
  const calls = createTalks();
  const listeners = new Set<(event: EventFrame) => void>([
    ({ event, payload }) => calls.onTalkFrame(event, payload),
  ]);
  const closeListeners = new Set<(client: Gateway["client"]) => void>([calls.talksLost]);

  async function credentials(): Promise<Credentials | null> {
    const [token, bootstrapToken, deviceToken] = await Promise.all([
      secrets.get("token"),
      secrets.get("bootstrap-token"),
      saved("device-token"),
    ]);
    return token || bootstrapToken || deviceToken ? { token, bootstrapToken } : null;
  }

  async function hasCredentials(): Promise<boolean> {
    return (await credentials()) !== null;
  }

  function open(url: string, { token, bootstrapToken }: Credentials): Promise<Gateway> {
    return new Promise((resolve, reject) => {
      let requestId = 0;
      let settled = false;
      let scopes: string[] = [];
      let methods: string[] = [];
      let capabilities: string[] = [];
      let lastActivity = Date.now();
      let tickMs = 30_000;
      let tickWatch: ReturnType<typeof setInterval> | undefined;
      const dropped = () => {
        clearInterval(tickWatch);
        if (current?.url === url) current = null;
        settle(new Error("Can't reach the gateway."));
        for (const listener of closeListeners) listener(client);
      };
      // The gateway ticks every `tickIntervalMs`. A socket that goes quiet (the Mac
      // slept, the network changed) can stay open for minutes without a close, and
      // closing it waits on the dead connection too, so after two missed ticks it's
      // dropped at once, as OpenClaw's own clients do.
      const watchTicks = (intervalMs: number) => {
        clearInterval(tickWatch);
        tickMs = intervalMs;
        lastActivity = Date.now();
        tickWatch = setInterval(() => {
          if (!client.connected) return clearInterval(tickWatch);
          if (Date.now() - lastActivity <= intervalMs * 2) return;
          logger.info("agent", "openclaw gateway went quiet", { url });
          client.stop();
          dropped();
        }, intervalMs);
      };
      const settle = (error: Error | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) {
          client.stop();
          reject(error);
        } else resolve({ url, client, scopes, methods, capabilities, woke });
      };
      // Asleep, the Mac misses the gateway's ticks without the socket closing, and the tick
      // watch's timer stands still: a socket quiet for more than a tick on waking is dropped at
      // once, so what's sent next goes on a new one. A tab of the web app coming back (also a
      // wake) heard its ticks all along, and keeps its socket.
      const woke = () => {
        if (!client.connected || Date.now() - lastActivity <= tickMs) return;
        logger.info("agent", "openclaw gateway went quiet while asleep", { url });
        client.stop();
        dropped();
      };
      const timer = setTimeout(
        () => settle(new Error("The gateway didn't answer.")),
        CONNECT_TIMEOUT_MS,
      );
      const p = platform();
      const clientInfo = {
        id: "gateway-client" as const,
        mode: "ui" as const,
        displayName: `Otter (${p.kind})`,
        version: p.appVersion,
        platform: p.kind,
      };
      const client: GatewayProtocolClient<GatewayBrowserDeviceAuthPlan> = new GatewayProtocolClient(
        {
          createSocket: (on) => {
            const socket = new WebSocket(url);
            socket.addEventListener("open", () => on.open());
            socket.addEventListener("message", (event) => on.message(String(event.data)));
            socket.addEventListener("close", (event) => on.close(event.code, event.reason));
            socket.addEventListener("error", () => on.error(new Error("Can't reach the gateway.")));
            return {
              isOpen: () => socket.readyState === WebSocket.OPEN,
              send: (data) => socket.send(data),
              close: (code, reason) => socket.close(code, reason),
            };
          },
          createRequestId: () => `otter-mail-${++requestId}`,
          buildConnectPlan: async ({ nonce, challengeTs }) =>
            lifecycle.buildPlan({
              client: clientInfo,
              role: "operator",
              defaultScopes: (await heldScopes()) ?? SCOPES,
              token: token || undefined,
              bootstrapToken: bootstrapToken || undefined,
              preferBootstrapToken: Boolean(bootstrapToken),
              nonce,
              challengeTs,
            }),
          buildConnectParams: (plan) => ({
            minProtocol: 4,
            maxProtocol: 4,
            client: clientInfo,
            role: plan.role,
            scopes: plan.scopes,
            caps: ["tool-events", "exec-approvals", "plugin-approvals"],
            auth: plan.auth,
            device: plan.device,
          }),
          onConnectHello: (hello, context) => lifecycle.acceptHello(hello, context.plan),
          onHello: (hello) => {
            pairingRequest = null;
            scopes = hello.auth?.scopes ?? [];
            const features = (
              hello as { features?: { methods?: string[]; capabilities?: string[] } }
            ).features;
            methods = features?.methods ?? [];
            capabilities = features?.capabilities ?? [];
            fullAccess = holdsAll(scopes);
            watchTicks(hello.policy?.tickIntervalMs ?? 30_000);
            if (bootstrapToken) void secrets.delete("bootstrap-token");
            settle(null);
            if (checkFailed) {
              checkFailed = false;
              recheck();
            }
            if (fullAccess) fullAccessRequest = null;
            else waitForFullAccess(url, client);
            // A watch waiting out its backoff needn't: the gateway is back.
            if (rewatchPending) scheduleWatch(0);
          },
          onConnectFailure: (error) => {
            const details = (error as { details?: { code?: string; requestId?: string } }).details;
            pairingRequest =
              details?.code === "PAIRING_REQUIRED" ? (details.requestId ?? null) : null;
            settle(error);
            return { closeCode: 1000, closeReason: "connect failed", stop: true, error };
          },
          onConnectError: (error) => {
            pairingRequest = null;
            settle(error);
          },
          resolveClose: () => ({ retry: false, notify: false }),
          onActivity: () => {
            lastActivity = Date.now();
          },
          onClose: dropped,
          onEvent: (event) => {
            for (const listener of listeners) listener(event);
          },
          handshake: { mode: "require-challenge", timeoutMs: CONNECT_TIMEOUT_MS },
          requestTimeoutMs: REQUEST_TIMEOUT_MS,
          reconnect: { initialMs: 1_000, multiplier: 2, maxMs: 30_000 },
        },
      );
      client.start();
    });
  }

  async function gateway(settings: OpenClawSettings): Promise<Gateway> {
    const { url } = settings;
    const creds = await credentials();
    if (!url || !creds) throw new Error("not_configured");
    stopWakeWatch ??= platform().onResume(() => {
      void current?.ready.then((g) => g.woke()).catch(() => {});
    });
    if (current?.url !== url) {
      disconnect();
      const ready = open(url, creds);
      current = { url, ready };
      void ready.then(lendTools, () => {});
      ready.catch(() => {
        if (current?.ready === ready) current = null;
      });
    }
    return current.ready;
  }

  function disconnect(): void {
    const previous = current;
    current = null;
    void previous?.ready
      .then((g) => {
        g.client.stop();
        // A stopped client doesn't report its close; runs on it find the next one.
        for (const listener of closeListeners) listener(g.client);
      })
      .catch(() => {});
  }

  async function connect(
    url: string,
    auth: { token: string } | { bootstrapToken: string },
  ): Promise<void> {
    resets++;
    if (watching) watching.settings = { ...watching.settings, url };
    for (const [requestId, turn] of turns)
      turn.finish({ requestId, type: "error", message: "detached" });
    disconnect();
    pairingRequest = null;
    fullAccess = null;
    fullAccessRequest = null;
    await secrets.delete("device-token");
    if ("token" in auth) {
      await secrets.delete("bootstrap-token");
      await secrets.set("token", auth.token);
    } else {
      await secrets.delete("token");
      await secrets.set("bootstrap-token", auth.bootstrapToken);
    }
  }

  async function heldScopes(): Promise<string[] | null> {
    const stored = await saved<{ scopes?: string[] }>("device-token");
    return stored?.scopes?.length ? stored.scopes : null;
  }

  async function allowFullAccess(settings: OpenClawSettings, changed: () => void): Promise<void> {
    const g = await gateway(settings);
    if (holdsAll(g.scopes)) return;
    const { requestId } = await g.client.request<{ requestId: string }>(
      "device.scopes.requestUpgrade",
      { scopes: [...new Set([...g.scopes, ...SCOPES])] },
    );
    fullAccessRequest = requestId;
    fullAccessChanged = changed;
    changed();
    waitForFullAccess(g.url, g.client);
  }

  /** Waits on the pending upgrade on this connection; one that drops leaves it pending for the next. */
  function waitForFullAccess(url: string, client: Gateway["client"]): void {
    const requestId = fullAccessRequest;
    if (!requestId) return;
    const done = () => {
      if (fullAccessRequest !== requestId) return;
      fullAccessRequest = null;
      fullAccessChanged();
    };
    client
      .request<{ status: string; deviceToken?: string; scopes?: string[] }>(
        "device.scopes.waitUpgrade",
        { requestId },
        { timeoutMs: null },
      )
      .then(async (result) => {
        logger.info("agent", "openclaw full access upgrade", { status: result.status });
        done();
        if (result.status !== "approved" || !result.deviceToken) return;
        await secrets.set(
          "device-token",
          JSON.stringify({ token: result.deviceToken, scopes: result.scopes ?? [] }),
        );
        if (current?.url === url) disconnect();
      })
      .catch((error: unknown) => {
        logger.info("agent", "openclaw full access upgrade failed", { error: String(error) });
        if (error instanceof GatewayProtocolRequestError) done();
      });
  }

  /**
   * Whether what you send goes through the Otter plugin as the gateway's owner: null without
   * the plugin, or without the full access its method needs.
   */
  async function ownerAllowed(): Promise<boolean | null> {
    const g = await current?.ready.catch(() => null);
    if (!g?.methods.includes(OTTER_SEND) || !holdsAll(g.scopes)) return null;
    let listed = ownerListed.get(g);
    if (!listed) {
      listed = ownerConfig(g).then((config) => config.listed);
      ownerListed.set(g, listed);
      listed.catch(() => ownerListed.delete(g));
    }
    return listed.catch(() => null);
  }

  const ownerListed = new WeakMap<Gateway, Promise<boolean>>();

  /** Lists the Otter plugin's sender in `commands.ownerAllowFrom` (beside any owners there are), and lets it brief the agent. */
  async function allowOwner(settings: OpenClawSettings): Promise<void> {
    const g = await gateway(settings);
    const { listed, owners, hash } = await ownerConfig(g);
    ownerListed.delete(g);
    if (listed) return;
    const listedOwners = owners.some((entry) => String(entry).trim() === OTTER_OWNER)
      ? owners
      : [...owners, OTTER_OWNER];
    await g.client.request("config.patch", {
      raw: JSON.stringify({
        commands: { ownerAllowFrom: listedOwners },
        plugins: { entries: { otter: { hooks: { allowConversationAccess: true } } } },
      }),
      baseHash: hash,
      replacePaths: ["commands.ownerAllowFrom"],
      note: "Otter: what you send from Otter is the owner's, and the agent knows Otter's chats",
    });
    logger.info("agent", "openclaw owner allowed");
  }

  const turns = new Map<string, Turn>();
  const approvals = new Map<
    string,
    { requestId: string; approval: ApprovalRequest; kind?: string }
  >();
  const questions = new Map<string, { requestId: string; question: ChatQuestion }>();

  function askApproval(turn: Turn, payload: Record<string, unknown>): void {
    const request = (payload.request ?? {}) as Record<string, unknown>;
    if (request.sessionKey !== turn.sessionKey || typeof payload.id !== "string") return;
    const approval: ApprovalRequest = {
      id: payload.id,
      kind: "command",
      title: "Command approval",
      detail: String(request.command ?? request.commandPreview ?? "") || undefined,
      choices: ["once", "always", "deny"],
    };
    approvals.set(approval.id, { requestId: turn.requestId, approval });
    turn.emit({ requestId: turn.requestId, type: "approval", approval });
  }

  async function askSessionApproval(
    turn: Turn,
    snapshot: Record<string, unknown>,
    source: unknown,
  ): Promise<void> {
    const id = snapshot.id;
    const p = (snapshot.presentation ?? {}) as Record<string, unknown>;
    if (typeof id !== "string" || snapshot.status !== "pending" || approvals.has(id)) return;
    if (p.kind !== "exec" && p.kind !== "plugin" && p.kind !== "system-agent") return;
    if (typeof source === "string" && source !== turn.sessionKey) {
      turn.descendants.set(source, Promise.resolve(true));
    }
    const choices = ((p.allowedDecisions ?? []) as string[]).flatMap((d) => CHOICES[d] ?? []);
    const approval: ApprovalRequest =
      p.kind === "exec"
        ? {
            id,
            kind: "command",
            title: "Command approval",
            detail: String(p.commandText ?? "") || undefined,
            choices,
          }
        : {
            id,
            kind: "tool",
            // A change the agent asked OpenClaw to make to itself: its config, plugins, the gateway.
            title:
              p.kind === "system-agent"
                ? "Make a change to OpenClaw"
                : String(p.title ?? "") || "Tool approval",
            detail: String(p.description ?? "") || undefined,
            choices,
          };
    approvals.set(id, { requestId: turn.requestId, approval, kind: p.kind });
    if (typeof source === "string" && source !== turn.sessionKey)
      approval.reason = `Asked by ${await sessionName(turn, source)}`;
    if (approvals.get(id)?.approval !== approval) return;
    turn.emit({ requestId: turn.requestId, type: "approval", approval });
  }

  function approvalResolved(turn: Turn, id: unknown): void {
    if (typeof id === "string" && approvals.delete(id))
      turn.emit({ requestId: turn.requestId, type: "approvalResolved", approvalId: id });
  }

  async function askQuestion(turn: Turn, record: Record<string, unknown>): Promise<void> {
    if (typeof record.id !== "string" || typeof record.sessionKey !== "string") return;
    if (record.status !== "pending") return;
    if (record.sessionKey === turn.sessionKey) {
      if (record.runId && !ownsRun(turn, record.runId)) return;
    } else if (!(await descends(turn, record.sessionKey))) return;
    if (questions.has(record.id)) return;
    const question: ChatQuestion = {
      id: record.id,
      questions: ((record.questions ?? []) as Record<string, unknown>[]).map((q) => ({
        id: String(q.questionId),
        header: String(q.header ?? ""),
        question: String(q.question ?? ""),
        options: ((q.options ?? []) as { label: string; description?: string }[]).map((o) => ({
          label: o.label,
          ...(o.description ? { description: o.description } : {}),
        })),
        multiSelect: q.multiSelect === true,
        secret: q.isSecret === true,
      })),
      expiresAt: Number(record.expiresAtMs) || 0,
    };
    questions.set(question.id, { requestId: turn.requestId, question });
    turn.emit({ requestId: turn.requestId, type: "question", question });
  }

  // Gateways before 2026.7 refuse `includeApprovals`; their exec approvals are listed instead.
  async function watch(turn: Turn): Promise<void> {
    const { client } = turn.gateway;
    const key = turn.sessionKey;
    const subscribed = await client
      .request<{ approvalReplay?: { approvals?: Record<string, unknown>[] } }>(
        "sessions.messages.subscribe",
        { key, includeApprovals: true },
      )
      .catch(() => null);
    turn.sessionApprovals = subscribed !== null;
    if (!subscribed)
      void client
        .request("sessions.messages.subscribe", { key })
        .catch((error: unknown) =>
          logger.info("agent", "openclaw transcript watch failed", { error: String(error) }),
        );
    const [pendingApprovals, pendingQuestions] = await Promise.all([
      subscribed
        ? (subscribed.approvalReplay?.approvals ?? [])
        : client.request<Record<string, unknown>[]>("exec.approval.list", {}).catch(() => []),
      // Needs `operator.questions`, which a device paired before may not have yet.
      client
        .request<{ questions?: Record<string, unknown>[] }>("question.list", {})
        .catch(() => ({ questions: [] })),
    ]);
    await Promise.all([
      ...pendingApprovals.map((payload) =>
        subscribed
          ? askSessionApproval(turn, payload, payload.sourceSessionKey)
          : approvals.has(String(payload.id))
            ? undefined
            : askApproval(turn, payload),
      ),
      ...(pendingQuestions.questions ?? []).map((record) => askQuestion(turn, record)),
    ]);
  }

  /**
   * Follows a run until it ends. The gateway sends every connection its
   * sessions' events, so when the socket drops the run is picked up again on
   * the next one, and what went unseen is read from the transcript. A run
   * that goes quiet (a long command) is asked after, not given up on.
   */
  async function follow(
    turn: Turn,
    settings: OpenClawSettings,
    start: (going: () => boolean) => Promise<void>,
  ): Promise<void> {
    const { requestId, sessionKey, emit } = turn;
    let ended: (() => void) | null = null;
    const finished = new Promise<void>((resolve) => (ended = resolve));
    turn.finish = (event) => {
      if (!ended) return;
      emit(event);
      ended();
      ended = null;
    };
    turns.set(requestId, turn);

    const open = new Set<string>();
    /** Steps whose result came without the output: the transcript has it. */
    const bare = new Set<string>();
    // What went unseen (a dropped socket), never ended (a step whose result
    // didn't come) or came bare is read from the transcript before the turn ends.
    const settle = async (state?: RunState) => {
      turn.ending = true;
      if (turn.resynced || open.size > 0 || bare.size > 0) {
        try {
          state ??= await runState(turn);
          // Its message scrolled out of the history read: what streamed stays.
          if (ended && state.found)
            emit({ requestId, type: "transcript", messages: state.messages });
        } catch (error) {
          logger.info("agent", "openclaw transcript unavailable", { error: String(error) });
        }
      }
      turn.finish({ requestId, type: "done", responseId: null });
    };

    const adopt = (runId: string) => {
      // A message sent meanwhile (from any device) starts a run of its own.
      if (ownsRun(turn, runId) || sent.has(runId)) return;
      logger.info("agent", "openclaw run continues the turn", { requestId, runId });
      // The runs before it yielded: they're over.
      for (const id of [turn.runId, ...turn.steers]) turn.finals.add(id);
      turn.steers.add(runId);
      remember(announced, runId);
      waitOn(turn, false);
      turn.spawned = [];
      turn.text.nextRun();
    };

    let quiet: ReturnType<typeof setTimeout> | undefined;
    const hush = () => {
      clearTimeout(quiet);
      quiet = setTimeout(() => void check(), QUIET_MS);
    };
    const check = async () => {
      try {
        const state = await runState(turn);
        if (!ended) return;
        waitOn(turn, state.waiting, state.spawned);
        for (const id of state.active) adopt(id);
        if (state.active.length > 0 || turn.yielded) hush();
        else {
          turn.resynced = true;
          await settle(state);
        }
      } catch {
        hush();
      }
    };

    let reconnecting = false;
    const reconnect = async () => {
      if (reconnecting) return;
      reconnecting = true;
      clearTimeout(quiet);
      try {
        await pickUp();
      } finally {
        reconnecting = false;
      }
    };
    // Until the gateway is back, however long that takes (a sleep, a slow restart).
    const pickUp = async () => {
      for (let attempt = 0; ; attempt++) {
        await sleep(RECONNECT_DELAYS_MS[Math.min(attempt, RECONNECT_DELAYS_MS.length - 1)]);
        if (!ended) return;
        try {
          turn.gateway = await gateway(settings);
          turn.text = new OpenClawText(requestId, emit);
          const state = await runState(turn);
          if (!ended) return;
          logger.info("agent", "openclaw run picked up again", {
            requestId,
            active: state.active.length,
            waiting: state.waiting,
          });
          turn.resynced = true;
          waitOn(turn, state.waiting, state.spawned);
          for (const id of state.active) adopt(id);
          if (state.active.length === 0 && !turn.yielded) return await settle(state);
          catchUp(turn, state);
          await watch(turn);
          if (lost === turn.gateway.client) continue;
          return hush();
        } catch (error) {
          if (error instanceof Error && error.message === "not_configured")
            return turn.finish({ requestId, type: "error", message: "detached" });
          logger.info("agent", "openclaw reconnect failed", { requestId, error: String(error) });
        }
      }
    };

    const seen = new Set<string>();
    const unshown = new Set<string>();
    const startStep = (id: string | undefined, name: string, args: unknown) => {
      if (id?.startsWith("tool_call:")) return;
      if (id && seen.has(`${id}:start`)) return;
      if (id) seen.add(`${id}:start`);
      if (UNSHOWN_TOOLS.has(name)) {
        if (id) unshown.add(id);
        return;
      }
      if (id) open.add(id);
      turn.spawned.push(...spawnedBy(name, args));
      turn.text.boundary();
      emit({ requestId, type: "tool", id, step: openClawStep(name, args) });
    };
    /** The first end that has the output wins; one without it ("item" ends) only closes the step. */
    const endStep = (id: string | undefined, failed: boolean, result?: unknown) => {
      if (id?.startsWith("tool_call:") || (id && unshown.has(id))) return;
      const output = toolOutput(result);
      const reported = result !== undefined;
      if (id && (seen.has(`${id}:output`) || (seen.has(`${id}:done`) && !output))) return;
      if (id) {
        seen.add(`${id}:done`);
        if (output) seen.add(`${id}:output`);
        open.delete(id);
        if (reported) bare.delete(id);
        else if (!output) bare.add(id);
      }
      emit({
        requestId,
        type: "toolResult",
        id,
        output: output || (failed ? "(failed)" : "(done)"),
      });
    };
    /** The session's id: a compaction that runs on its own reports as `<session id>:native-compact`, without the key. */
    let sessionUuid: string | undefined;
    const compacting = (id: string) => {
      if (seen.has(id)) return;
      seen.add(id);
      emit({ requestId, type: "tool", id, step: COMPACTION });
    };
    const compacted = (id: string, output = "") => {
      compacting(id);
      emit({ requestId, type: "toolResult", id, output });
    };
    const compaction = (p: Record<string, unknown>) => {
      const run = String(p.runId ?? "");
      const ours =
        p.sessionKey === undefined
          ? sessionUuid !== undefined && run.startsWith(`${sessionUuid}:`)
          : p.sessionKey === sessionKey;
      if (!ours) return;
      hush();
      const data = (p.data ?? {}) as Record<string, unknown>;
      const id = compactionId(data.itemId ?? run);
      if (data.phase === "start") compacting(id);
      else if (data.phase === "end" && (data.completed === true || data.willRetry !== true))
        compacted(id, data.completed === true ? "" : "Context compaction failed");
    };
    const onEvent = ({ event, payload }: EventFrame) => {
      const p = (payload ?? {}) as Record<string, unknown>;
      // `otter.compaction`: what the Otter plugin reports of a compaction before a run.
      if (event === "agent" && (p.stream === "compaction" || p.stream === "otter.compaction"))
        return compaction(p);
      if (event === "session.approval") {
        if (p.sessionKey !== sessionKey) return;
        const snapshot = (p.approval ?? {}) as Record<string, unknown>;
        if (p.phase === "pending") void askSessionApproval(turn, snapshot, p.sourceSessionKey);
        else approvalResolved(turn, snapshot.id);
        return;
      }
      if (event === "exec.approval.requested") {
        if (!turn.sessionApprovals) askApproval(turn, p);
        return;
      }
      if (event === "exec.approval.resolved") return approvalResolved(turn, p.id);
      if (event === "question.requested") return void askQuestion(turn, p);
      if (event === "question.resolved") {
        if (typeof p.id === "string" && questions.delete(p.id))
          emit({ requestId, type: "questionResolved", questionId: p.id });
        return;
      }
      if (p.sessionKey !== sessionKey) return;
      if (typeof p.sessionId === "string") sessionUuid = p.sessionId;
      if (event === "session.message") {
        const row = (p.message ?? {}) as Record<string, unknown>;
        const meta = (row.__openclaw ?? {}) as {
          runId?: string;
          mirrorOrigin?: unknown;
          toolOutput?: { source?: string };
          itemId?: unknown;
          id?: unknown;
        };
        // A compaction before the run starts sends no events of its own, only this row.
        if (isCompaction(row)) return compacted(compactionId(meta.itemId ?? meta.id));
        if (!turn.resynced) return;
        if ((meta.runId && !ownsRun(turn, meta.runId)) || meta.mirrorOrigin) return;
        if (meta.toolOutput?.source === "provider-response") return;
        hush();
        if (row.role === "assistant" && Array.isArray(row.content))
          for (const part of row.content as Record<string, unknown>[]) {
            if (part.type === "toolCall")
              startStep(
                typeof part.id === "string" ? part.id : undefined,
                String(part.name ?? "tool"),
                part.arguments,
              );
          }
        if (row.role === "toolResult")
          endStep(
            typeof row.toolCallId === "string" ? row.toolCallId : undefined,
            row.isError === true,
            row,
          );
        return;
      }
      // A steer's run may end before its id is back from `chat.send`.
      if (event === "chat" && p.state === "final" && typeof p.runId === "string")
        turn.finals.add(p.runId);
      if (
        turn.yielded &&
        event === "agent" &&
        p.stream === "lifecycle" &&
        (p.data as { phase?: unknown } | undefined)?.phase === "start" &&
        typeof p.runId === "string"
      )
        adopt(p.runId);
      if (p.runId && !ownsRun(turn, p.runId)) return;
      hush();
      if (event === "agent" && p.stream === "assistant") {
        turn.text.assistant((p.data ?? {}) as Record<string, unknown>);
        return;
      }
      if (event === "agent" && p.stream === "item") {
        const data = (p.data ?? {}) as Record<string, unknown>;
        if (data.kind === "preamble" && typeof data.progressText === "string")
          turn.text.preamble(
            typeof data.itemId === "string" ? data.itemId : undefined,
            data.progressText,
            data.phase === "end",
          );
        else if (
          data.kind === "tool" &&
          data.phase === "end" &&
          typeof data.toolCallId === "string"
        )
          endStep(data.toolCallId, data.status === "failed");
        return;
      }
      if (event === "agent" && p.stream === "tool") {
        const data = (p.data ?? {}) as Record<string, unknown>;
        const id = typeof data.toolCallId === "string" ? data.toolCallId : undefined;
        if (data.phase === "start") startStep(id, String(data.name ?? "tool"), data.args);
        else if (data.phase === "result") endStep(id, data.isError === true, data.result);
        return;
      }
      if (event !== "chat") return;
      switch (p.state) {
        case "delta":
          turn.text.chat(p);
          break;
        case "final":
          turn.text.chat(p, true);
          clearTimeout(quiet);
          if (p.yielded === true) {
            waitOn(turn, true);
            hush();
          } else if ([turn.runId, ...turn.steers].every((id) => turn.finals.has(id))) void settle();
          else void check();
          break;
        case "aborted":
          turn.finish({ requestId, type: "error", message: "cancelled" });
          break;
        case "error":
          turn.finish({
            requestId,
            type: "error",
            message: `agent_error: ${String(p.errorMessage ?? "The run failed.")}`,
          });
          break;
      }
    };
    // Until it has started, `start` deals with a dropped socket itself (a send it may have to repeat).
    let started = false;
    /** The last connection that closed: one that closes while subscribing is picked up after. */
    let lost: Gateway["client"] | null = null;
    const onClose = (client: Gateway["client"]) => {
      lost = client;
      if (started && client === turn.gateway.client) void reconnect();
    };
    listeners.add(onEvent);
    closeListeners.add(onClose);
    try {
      hush();
      await start(() => ended !== null);
      started = true;
      if (lost === turn.gateway.client) void reconnect();
      await finished;
    } catch (error) {
      logger.info("agent", "openclaw turn failed", { requestId, error: String(error) });
      turn.finish({
        requestId,
        type: "error",
        message: `agent_error: ${error instanceof Error ? error.message : String(error)}`,
      });
    } finally {
      clearTimeout(quiet);
      listeners.delete(onEvent);
      closeListeners.delete(onClose);
      turns.delete(requestId);
      for (const [approvalId, owner] of approvals) {
        if (owner.requestId !== requestId) continue;
        approvals.delete(approvalId);
        emit({ requestId, type: "approvalResolved", approvalId });
      }
      for (const [questionId, owner] of questions) {
        if (owner.requestId !== requestId) continue;
        questions.delete(questionId);
        emit({ requestId, type: "questionResolved", questionId });
      }
      void turn.gateway.client
        .request("sessions.messages.unsubscribe", { key: sessionKey })
        .catch(() => {});
    }
  }

  let watching: Watching | null = null;
  let watchedClient: Gateway["client"] | null = null;
  let rewatch: ReturnType<typeof setTimeout> | undefined;
  let rewatchPending = false;
  /** Runs already reported, or another device's continuation. */
  const announced = new Set<string>();
  /** Runs of messages sent to a watched session, from any device. */
  const sent = new Set<string>();
  /** Sessions whose run yielded: the run that starts next is its continuation, followed where it was sent. */
  const continuing = new Set<string>();
  /**
   * Runs in a watched session seen starting and not yet ended. The gateway lists a call's runs
   * (what the voice asked of the agent) neither as active nor in the history until they write.
   */
  const going = new Set<string>();

  function announce(
    sessionKey: string,
    runId: string,
    {
      title,
      deliveredAt,
      delivery,
    }: { title?: string; deliveredAt?: number; delivery?: AgentRun["delivery"] } = {},
  ): void {
    const watched = watching?.sessions.has(sessionKey);
    if (!watching || (!watched && !pointed.has(sessionKey))) return;
    if (announced.has(runId) || sent.has(runId)) return;
    // A turn going in the chat follows its own runs; what was delivered meanwhile waits for it to end.
    if (!delivery)
      for (const turn of turns.values())
        if (turn.sessionKey === sessionKey && (!turn.ending || ownsRun(turn, runId))) return;
    remember(announced, runId);
    logger.info("agent", "openclaw run of its own", { runId });
    watching.started({
      sessionId: sessionKey,
      requestId: `${AGENT_RUN}${runId}`,
      ...(!watched && { chat: { title: title ?? "OpenClaw" } }),
      ...(deliveredAt !== undefined && { deliveredAt }),
      ...(delivery && { delivery }),
    });
  }

  listeners.add(({ event, payload }) => {
    const p = (payload ?? {}) as Record<string, unknown>;
    if (typeof p.sessionKey !== "string" || !watching?.sessions.has(p.sessionKey)) return;
    if (event === "agent" && p.stream === "lifecycle" && typeof p.runId === "string") {
      const phase = (p.data as { phase?: unknown } | undefined)?.phase;
      if (phase === "start") remember(going, p.runId);
      else if (phase === "end" || phase === "error") going.delete(p.runId);
    }
    // Written into the chat by no run of it (a scheduled job's result, kept here when it had no
    // channel to go to): only the session's change says so.
    if (event === "sessions.changed") {
      // A turn going in the chat follows it already.
      for (const turn of turns.values())
        if (turn.sessionKey === p.sessionKey && !turn.ending) return;
      return catchUpSoon();
    }
    const row = p.message as Record<string, unknown> | undefined;
    const key = event === "session.message" && row?.role === "user" ? sendKeyOf(row) : undefined;
    if (key) {
      remember(sent, key);
      // A message sent from elsewhere after a yield ends the turn waiting on it, as one sent here does.
      for (const turn of turns.values())
        if (turn.sessionKey === p.sessionKey && turn.yielded && !ownsRun(turn, key)) {
          continuing.delete(turn.sessionKey);
          turn.finish({ requestId: turn.requestId, type: "done", responseId: null });
        }
    }
    if (event === "chat" && p.state === "final" && p.yielded === true) continuing.add(p.sessionKey);
    const phase = (p.data as { phase?: unknown } | undefined)?.phase;
    if (event !== "agent" || p.stream !== "lifecycle" || phase !== "start") return;
    if (typeof p.runId !== "string") return;
    // Only the first run after a yield can be its continuation, whatever it is.
    const continues = continuing.delete(p.sessionKey) && !sent.has(p.runId);
    if (continues) remember(announced, p.runId);
    else announce(p.sessionKey, p.runId);
  });

  closeListeners.add((client) => {
    if (client !== watchedClient) return;
    watchedClient = null;
    scheduleWatch(RECONNECT_DELAYS_MS[0]);
  });

  function scheduleWatch(delay: number): void {
    clearTimeout(rewatch);
    rewatchPending = true;
    rewatch = setTimeout(() => {
      rewatchPending = false;
      void ensureWatching(delay);
    }, delay);
  }

  async function ensureWatching(delay = 0): Promise<void> {
    if (!watching) return;
    try {
      const g = await gateway(watching.settings);
      if (g.client === watchedClient) return;
      await g.client.request("sessions.subscribe", {});
      // What yielded while this device wasn't listening is read from history now.
      continuing.clear();
      await catchUpSessions(g);
      watchedClient = g.client;
    } catch (error) {
      // No gateway to watch until one is connected (which watches again).
      if (error instanceof Error && error.message === "not_configured") return;
      logger.info("agent", "openclaw watch failed", { error: String(error) });
      scheduleWatch(Math.min(Math.max(delay * 2, RECONNECT_DELAYS_MS[0]), 60_000));
    }
  }

  /** Still this connection: a new one lends the tools itself. */
  async function isCurrent(g: Gateway): Promise<boolean> {
    const now = await current?.ready.catch(() => null);
    return now?.client === g.client;
  }

  /** This device, to the gateway's plugin: which of the user's devices runs a call. */
  const toolDevice = crypto.randomUUID();
  /** Each chat's caller: what it allowed for the chat holds for its next calls. */
  const toolCallers = new Map<string, ToolCaller>();

  /**
   * What the agent's own turn can't change: OpenClaw keeps a scheduled task's prompt to the chat
   * that made it, or to a channel owner it vouches for, and it vouches only for channels it ships
   * or installs from its catalog. This device, the user's, changes it instead, once they allow it
   * in the chat.
   */
  const updateScheduledTask = (sessionKey: string): AgentTool => ({
    name: "update_scheduled_task",
    title: "Change a scheduled task",
    description:
      "Replaces the prompt of one of the gateway's automations (scheduled tasks), as the user, once they allow it. Use it when the cron tool refuses to change an automation's prompt because it has no recorded owner or belongs to another conversation, or can't find it. The cron tool still enables, disables, reschedules, runs and removes them.",
    input: {
      type: "object",
      properties: {
        task: { type: "string", description: "The automation's id, or its name." },
        prompt: {
          type: "string",
          description: "Its whole new prompt, which replaces the one it has.",
        },
      },
      required: ["task", "prompt"],
    },
    async run(args, ctx) {
      // From the user's own message in a chat: a scheduled run reading mail mustn't rewrite what
      // runs next, even in a chat that has a turn open.
      const run = toolRuns.get(sessionKey);
      if (![...turns.values()].some((t) => t.sessionKey === sessionKey && ownsRun(t, run)))
        throw new Error("Scheduled tasks change only from what you send in an Otter chat.");
      const task = typeof args.task === "string" ? args.task.trim() : "";
      const prompt = typeof args.prompt === "string" ? args.prompt.trim() : "";
      if (!task || !prompt) throw new Error('"task" and "prompt" are required.');
      const g = await cronGateway((await agentSettings(id)) as OpenClawSettings);
      const found = await promptedTask(g, task);
      await ctx.confirm(`Change what “${found.name}” asks to:\n\n${prompt}`);
      await setTaskPrompt(g, found, prompt);
      return { ok: true, task: found.id, name: found.name };
    },
  });

  function toolCaller(sessionKey: string): ToolCaller {
    let caller = toolCallers.get(sessionKey);
    if (!caller) {
      caller = {
        // A change asks in the chat first unless the agent has full access, as Claude's and Codex's do.
        mode: async () => ((await agentSettings(id)) as OpenClawSettings).runtimeMode,
        tools: [updateScheduledTask(sessionKey)],
        turn: () => {
          const here = [...turns.values()].filter((t) => t.sessionKey === sessionKey);
          const run = toolRuns.get(sessionKey);
          const turn = here.find((t) => ownsRun(t, run)) ?? here.at(-1);
          return turn ? { requestId: turn.requestId, emit: turn.emit } : null;
        },
      };
      toolCallers.set(sessionKey, caller);
    }
    return caller;
  }

  /** Each chat's calls running or queued: stopping its turn stops them. */
  const toolStops = new Map<string, Set<AbortController>>();

  /** The run each chat's latest call came from: its turn asks for approval and owns its pages. */
  const toolRuns = new Map<string, string | undefined>();

  /** On the connection to that gateway now: a call outlives the one it came on. */
  async function onGateway(g: Gateway): Promise<Gateway> {
    const now = current?.url === g.url ? await current.ready.catch(() => null) : null;
    return now ?? g;
  }

  /**
   * Otter's tools (mail, calendars, the browser) for the gateway's agents: this device asks
   * the plugin for calls while it watches the gateway, runs each and answers.
   */
  async function lendTools(g: Gateway): Promise<void> {
    if (!g.methods.includes(TOOLS_NEXT) || !holdsAll(g.scopes) || !hostsTools()) return;
    const offer = agentTools({
      mode: () => "approval-required",
      turn: () => null,
      tools: [updateScheduledTask("")],
    }).map((t) => ({
      name: t.name,
      title: t.title,
      description: t.description,
      input: t.input,
    }));
    while (await isCurrent(g)) {
      let calls: {
        callId: string;
        name: string;
        args: Record<string, unknown>;
        sessionKey: string;
        runId?: string;
      }[];
      try {
        ({ calls } = await g.client.request<{ calls: typeof calls }>(
          TOOLS_NEXT,
          {
            device: toolDevice,
            tools: offer,
            sessions: [...new Set([...turns.values()].map((t) => t.sessionKey))],
            instructions: REMOTE_TOOL_INSTRUCTIONS,
            waitMs: TOOLS_POLL_MS,
          },
          { timeoutMs: TOOLS_POLL_MS + 15_000 },
        ));
      } catch (error) {
        // A dropped connection ends it (the next one lends them again); anything else, again soon.
        logger.info("agent", "openclaw tools poll failed", { error: String(error) });
        await sleep(RECONNECT_DELAYS_MS[2]);
        continue;
      }
      for (const call of calls) void runCall(g, call);
    }
  }

  /** Takes a call (another device may have it by now: then it isn't run), runs it and answers. */
  async function runCall(
    g: Gateway,
    call: {
      callId: string;
      name: string;
      args: Record<string, unknown>;
      sessionKey: string;
      runId?: string;
    },
  ): Promise<void> {
    // Over the connection there is now, a few times: a reconnect mustn't lose a change that's done.
    const reply = async (params: Record<string, unknown>) => {
      for (let attempt = 0; ; attempt++) {
        try {
          return await (
            await onGateway(g)
          ).client.request<{ ok?: boolean }>("otter.tools.result", {
            callId: call.callId,
            device: toolDevice,
            ...params,
          });
        } catch (error) {
          if (error instanceof GatewayProtocolRequestError || attempt >= 3) throw error;
          await sleep(RECONNECT_DELAYS_MS[attempt + 1]);
        }
      }
    };
    try {
      if (!(await reply({ taken: true })).ok) return;
      toolRuns.set(call.sessionKey, call.runId);
      const stop = new AbortController();
      const stops = toolStops.get(call.sessionKey) ?? new Set();
      toolStops.set(call.sessionKey, stops.add(stop));
      try {
        const caller = toolCaller(call.sessionKey);
        await reply(await runAgentTool(caller, call.name, call.args ?? {}, stop.signal));
      } finally {
        stops.delete(stop);
      }
    } catch (error) {
      logger.info("agent", "openclaw tool call failed", { tool: call.name, error: String(error) });
    }
  }

  /**
   * Chats to catch up on whatever their last activity, from their last message
   * on (one just watched, or whose turn was just picked up again), until a catch-up gets through.
   */
  const fresh = new Set<string>();

  /**
   * Sessions the gateway delivered to that no chat here watches (a job that runs in a session of
   * its own, or a push tapped for a session with no chat here yet): caught up on like the agent's
   * Otter session, so they start a chat. True once what was delivered has had time to be written:
   * then the session's last run starts the chat even when nothing in it is new, and the pointer goes.
   */
  const pointed = new Map<string, { settled: boolean; kind?: string }>();

  function catchUpNow(): void {
    if (!watching) return;
    if (watchedClient)
      void current?.ready.then(catchUpSessions).catch(() => {
        watchedClient = null;
        scheduleWatch(RECONNECT_DELAYS_MS[0]);
      });
    else void ensureWatching();
  }

  let catchingUp: ReturnType<typeof setTimeout> | undefined;
  /** Once a burst of changes settles. */
  function catchUpSoon(): void {
    clearTimeout(catchingUp);
    catchingUp = setTimeout(catchUpNow, CHANGE_SETTLE_MS);
  }

  /** Runs the agent started while this device wasn't listening: going now, or written since the chat last ended. */
  async function catchUpSessions(g: Gateway): Promise<void> {
    const caught = new Set(fresh);
    const delivered = new Map(pointed);
    const started = new Set<string>();
    const { sessions = [] } = await g.client.request<{ sessions?: Record<string, unknown>[] }>(
      "sessions.list",
      { limit: 200 },
    );
    // A session past the list's first page is read by its key.
    const listed = new Set(sessions.map((row) => String(row.key)));
    for (const key of delivered.keys()) if (!listed.has(key)) sessions.push({ key });
    let names: Map<string, string> | undefined;
    for (const row of sessions) {
      const key = String(row.key);
      const watched = watching?.sessions.get(key);
      if (watched === undefined && !delivered.has(key)) continue;
      const active = (row.activeRunIds as string[] | undefined) ?? [];
      // A job's result written into a chat moves its updatedAt only, not its lastActivityAt.
      const activity = Math.max(Number(row.lastActivityAt) || 0, Number(row.updatedAt) || 0);
      const cursor = watched === undefined ? undefined : watching?.cursors.get(key);
      const since =
        watched === undefined ? Date.now() - DELIVERED_BACKLOG_MS : fresh.has(key) ? 0 : watched;
      const backlog = Date.now() - DELIVERED_BACKLOG_MS;
      const quiet = active.length === 0 && activity <= since;
      if (cursor !== undefined && active.length === 0 && readAt.get(key) === activity) continue;
      // A chat first read with nothing new, nor anything lately to have missed, only needs where it's up to.
      const startOnly =
        watched !== undefined && cursor === undefined && quiet && activity <= backlog;
      const read = g.client.request<{
        sessionId?: string;
        messages?: Record<string, unknown>[];
        sessionInfo?: { activeRunIds?: string[] };
      }>("chat.history", { sessionKey: key, limit: startOnly ? 1 : 200 });
      // A session pointed at that the gateway doesn't have (yet) leaves the others to be read.
      const history = watched === undefined ? await read.catch(() => null) : await read;
      if (!history) continue;
      const rows = history.messages ?? [];
      // A session read by its key, past the list's first page, says what runs in it here.
      const going = [...new Set([...active, ...(history.sessionInfo?.activeRunIds ?? [])])];
      readAt.set(key, activity);
      const at = cursorOf(history.sessionId, rows);
      if (watched !== undefined && at && at !== cursor) watching?.read?.(key, at);
      if (startOnly) continue;
      let runs: string[];
      if (cursor !== undefined)
        runs = newRuns(lastRun, key, rows, rowsAfter(rows, cursor, history.sessionId), going);
      else {
        runs = agentRunsSince(rows, since, going);
        // A chat read for the first time catches up on what was delivered to it while it was missed.
        for (const id of deliveredSince(rows, backlog)) if (!runs.includes(id)) runs.push(id);
        const pointer = delivered.get(key);
        // A push was tapped for this session: for Finished taps include the latest completed run
        // even if an earlier delivery is already present; otherwise fall back to its last run once
        // the delayed pass has given a new delivery time to land.
        if (watched === undefined && pointer?.kind) {
          const last =
            pointer.kind === "finished"
              ? (lastShownRun(rows, { deliveries: false, active: going }) ??
                lastShownRun(rows, { active: going }))
              : runs.length === 0 && pointer.settled
                ? lastShownRun(rows, { active: going })
                : undefined;
          if (last && !runs.includes(last)) runs.push(last);
          // The chat follows one run at a time: what finished first, not behind a run still going
          // (one whose continuation is going counts).
          if (pointer.kind === "finished") {
            const chained = new Set(
              runChains(rows)
                .filter((c) => c.some((m) => going.includes(String(runOf(m)))))
                .flatMap((c) => c.map((m) => String(runOf(m)))),
            );
            const isGoing = (id: string) => going.includes(id) || chained.has(id);
            runs = [...runs.filter((id) => !isGoing(id)), ...runs.filter(isGoing)];
          }
        }
        lastRun.set(
          key,
          rows.findLast((m) => runOf(m) !== undefined && !isDelivery(m)),
        );
      }
      if (runs.length > 0) names ??= await agentNames(g);
      if (runs.length > 0) started.add(key);
      for (const id of runs) {
        const at = deliveredAt(rows, id);
        const delivery = await deliveryOf(g, rows, id, names?.get(agentOf(key)));
        // A chat a delivery starts is named for the automation that sent it, and when.
        const title =
          watched !== undefined
            ? undefined
            : (delivery?.kind === "automation" && delivery.name
                ? `${delivery.name} · ${shortDate(at ?? Date.now())}`
                : undefined) ||
              sessionTitle(row) ||
              names?.get(agentOf(key));
        announce(key, id, { title, deliveredAt: at, delivery });
      }
    }
    for (const key of caught) fresh.delete(key);
    for (const [key, entry] of delivered)
      if (entry.settled || started.has(key)) pointed.delete(key);
  }

  /** The gateway's session timestamp when this device last read it, so an unchanged one isn't read again. */
  const readAt = new Map<string, number>();
  /** The last row of a run read in each session: what follows it in a later read continues that run. */
  const lastRun = new Map<string, Record<string, unknown> | undefined>();

  /** The gateway's automations, by id: a finished one-shot is gone, so null. */
  const jobs = new Map<string, Promise<Job>>();

  function jobOf(g: Gateway, id: string): Promise<Job> {
    let job = jobs.get(id);
    if (!job) {
      job = g.client
        .request<{ name?: unknown; schedule?: Record<string, unknown> }>("cron.get", { id })
        .then((found) => ({
          ...(typeof found.name === "string" && found.name ? { name: found.name } : {}),
          ...(found.schedule ? { schedule: scheduleText(found.schedule) } : {}),
        }))
        .catch(() => null);
      jobs.set(id, job);
      // A job's name or schedule can change: read it again before long.
      setTimeout(() => jobs.delete(id), JOB_CACHE_MS);
    }
    return job;
  }

  /**
   * What a delivery is: an automation's result (`automation-result`, with its job), or a message the
   * agent sent (`delivery-mirror`: the message tool). Nothing for a run.
   */
  async function deliveryOf(
    g: Gateway,
    rows: Record<string, unknown>[],
    runId: string,
    agent: string | undefined,
  ): Promise<AgentRun["delivery"]> {
    if (!runId.startsWith("delivery:")) return undefined;
    const row = rows.find((m) => runOf(m) === runId);
    if (row?.model !== "automation-result") {
      // The message tool's copy of a reply a turn of this chat sent (`<run>:message-tool:…`): its answer.
      const key = String(
        (row?.__openclaw as { idempotencyKey?: unknown } | undefined)?.idempotencyKey,
      );
      const sender = /^(.+?):message-tool:/.exec(key)?.[1];
      if (sender && rows.some((m) => runOf(m) === sender)) return undefined;
      return { kind: "message", ...(agent && { from: agent }) };
    }
    const jobId = (row.openclawAutomation as { jobId?: unknown } | undefined)?.jobId;
    const job = typeof jobId === "string" ? await jobOf(g, jobId) : null;
    return { kind: "automation", ...(typeof jobId === "string" ? { jobId } : {}), ...job };
  }

  async function cronGateway(settings: OpenClawSettings): Promise<CronGateway> {
    const g = await gateway(settings).catch((error: unknown) => {
      throw new Error(CONNECT_PROBLEMS[connectError(error)] ?? CONNECT_PROBLEMS.unreachable);
    });
    return {
      request: (method, params) => g.client.request(method, params),
      scopes: g.scopes,
      otterChannel: g.methods.includes(OTTER_SEND),
    };
  }

  const request =
    (g: Gateway): Request =>
    (method, params) =>
      g.client.request(method, params);

  // One at a time: each patch names the config it read, and the gateway refuses it once another
  // has landed since.
  let configWrite: Promise<unknown> = Promise.resolve();

  return {
    connect,
    allowFullAccess,
    allowOwner,

    async models(settings) {
      const g = await gateway(settings);
      return holdsAll(g.scopes) ? openClawModels(request(g)) : null;
    },

    change(settings, agentId, change) {
      const write = configWrite.then(async () =>
        changeOpenClaw(request(await gateway(settings)), agentId, change),
      );
      configWrite = write.catch(() => {});
      return write;
    },

    async settingsView() {
      return {
        hasToken: await hasCredentials(),
        pairingRequest,
        fullAccess: { allowed: fullAccess, request: fullAccessRequest },
        owner: await ownerAllowed(),
      };
    },

    async checkStatus(settings) {
      const base = {
        version: null,
        models: [],
        model: null,
        sessions: true,
      };
      if (!settings.url || !(await credentials())) {
        return {
          ...base,
          installed: false,
          status: "warning",
          auth: { status: "unknown" },
          message: "Paste a setup code to connect.",
        };
      }
      let connected = false;
      // A connection this check opens needn't check again.
      checkFailed = false;
      try {
        const g = await gateway(settings);
        connected = true;
        const [{ defaultId, agents }, me, talk] = await Promise.all([
          listAgents(g),
          whoAmI(g),
          talkReady(talkGateway(g)),
        ]);
        return {
          ...base,
          installed: true,
          status: "ready",
          auth: { status: "authenticated", ...me },
          talk,
          models: agents.map((agent) => ({
            slug: agent.id,
            name: agent.identity?.name ?? agent.name ?? agent.id,
            ...(agent.id === defaultId ? { isDefault: true } : {}),
            avatar: agentAvatar(agent),
            emoji: agent.identity?.emoji,
          })),
          message: new URL(settings.url).host,
        };
      } catch (error) {
        checkFailed = true;
        const code = connectError(error);
        logger.info("agent", "openclaw check failed", { code, error: String(error) });
        // Connected, but the gateway refused what was asked (restarting, a missing scope).
        if (connected && error instanceof GatewayProtocolRequestError)
          return {
            ...base,
            installed: true,
            status: "error",
            auth: { status: "authenticated" },
            message: `The gateway answered: ${error.message}`,
          };
        return {
          ...base,
          installed: code !== "unreachable",
          status: code === "pairing_required" ? "warning" : "error",
          auth: { status: code === "unreachable" ? "unknown" : "unauthenticated" },
          message:
            code === "pairing_required"
              ? "Approve this device on the gateway."
              : code === "origin_not_allowed"
                ? "The gateway doesn't allow this site yet."
                : code === "unauthorized"
                  ? "The gateway refused the setup code or token. Make a new setup code."
                  : "Can't reach the gateway.",
        };
      }
    },

    async sendTurn(input, settings, emit) {
      const { requestId } = input;
      let g: Gateway;
      try {
        g = await gateway(settings);
      } catch (error) {
        return emit({ requestId, type: "error", message: connectError(error) });
      }

      let sessionKey = input.sessionId;
      if (!sessionKey) {
        sessionKey = `agent:${await startingAgent(g, settings)}:otter-mail:${crypto.randomUUID()}`;
        emit({ requestId, type: "session", sessionId: sessionKey });
        void nameSession(g, sessionKey, input.input, (title) =>
          emit({ requestId, type: "title", title }),
        );
      }

      const attachments = await Promise.all(
        (input.attachments ?? []).map(async (a) => ({
          type: a.kind,
          mimeType: a.mime,
          fileName: a.name,
          content: toBase64(await readAttachment(a)),
        })),
      );

      const turn = newTurn(requestId, sessionKey, g, emit);
      const send = {
        sessionKey,
        message: input.input,
        idempotencyKey: requestId,
        ...(attachments.length > 0 ? { attachments } : {}),
      };
      // The gateway closes the connection on a bigger message, and every chat on it with it.
      if (JSON.stringify(send).length > MAX_MESSAGE_BYTES)
        return emit({
          requestId,
          type: "error",
          message: "refused: Those files are too large for OpenClaw: about 18 MB per message.",
        });
      await follow(turn, settings, async (going) => {
        let sent: { runId?: string } | undefined;
        try {
          sent = await sendAsOwner(g, send, toolDevice);
        } catch (error) {
          if (error instanceof GatewayProtocolRequestError) throw error;
          // The socket went before the gateway answered, which may have the message already.
          logger.info("agent", "openclaw send lost its connection", { requestId });
          for (let attempt = 0; !sent; attempt++) {
            await sleep(RECONNECT_DELAYS_MS[Math.min(attempt, RECONNECT_DELAYS_MS.length - 1)]);
            if (!going()) return;
            try {
              turn.gateway = await gateway(settings);
              const { found } = await runState(turn);
              if (!going()) return;
              sent = found ? {} : await sendAsOwner(turn.gateway, send, toolDevice);
            } catch (retry) {
              if (retry instanceof GatewayProtocolRequestError) throw retry;
              if (retry instanceof Error && retry.message === "not_configured") throw retry;
              logger.info("agent", "openclaw send retry failed", {
                requestId,
                error: String(retry),
              });
            }
          }
        }
        turn.runId = sent.runId ?? requestId;
        await watch(turn);
      });
    },

    /**
     * A run the panel lost track of (the app quit, the window closed): still
     * followed here → the panel gets the run so far; else it's found on the
     * gateway by its send, shown as far as it got, and followed if it's going.
     */
    async resume({ requestId, sessionId }, settings, emit) {
      const following = turns.get(requestId);
      if (following) {
        try {
          catchUp(following, await runState(following));
        } catch (error) {
          logger.info("agent", "openclaw transcript unavailable", { error: String(error) });
        }
        for (const { requestId: owner, approval } of approvals.values())
          if (owner === requestId) emit({ requestId, type: "approval", approval });
        for (const { requestId: owner, question } of questions.values())
          if (owner === requestId) emit({ requestId, type: "question", question });
        return;
      }
      let turn: Turn;
      let state: RunState;
      try {
        turn = newTurn(requestId, sessionId, await gateway(settings), emit);
        state = await runState(turn);
      } catch (error) {
        logger.info("agent", "openclaw resume failed", { requestId, error: String(error) });
        return emit({ requestId, type: "error", message: "detached" });
      }
      logger.info("agent", "openclaw resume", {
        requestId,
        found: state.found,
        active: state.active.length,
        waiting: state.waiting,
      });
      const agentRun = requestId.startsWith(AGENT_RUN);
      if (agentRun && going.has(turn.runId) && !state.active.includes(turn.runId))
        state.active.push(turn.runId);
      // A run may not have written anything yet: one the agent started, or a message
      // still queued (behind another run, a compaction), which the gateway lists as active.
      if (!state.found && !state.active.includes(turn.runId))
        return emit(
          agentRun
            ? { requestId, type: "done", responseId: null }
            : { requestId, type: "error", message: "not_received" },
        );
      catchUp(turn, state);
      waitOn(turn, state.waiting, state.spawned);
      for (const id of state.active)
        if (id !== turn.runId) {
          turn.steers.add(id);
          remember(announced, id);
        }
      if (!state.active.includes(turn.runId)) turn.finals.add(turn.runId);
      if (state.active.length === 0 && !state.waiting)
        return emit({ requestId, type: "done", responseId: null });
      await follow(turn, settings, () => watch(turn));
    },

    cancel(requestId) {
      const turn = turns.get(requestId);
      if (!turn) return;
      for (const stop of toolStops.get(turn.sessionKey) ?? []) stop.abort();
      const caller = toolCallers.get(turn.sessionKey);
      if (caller) cancelToolApprovals(caller);
      // Waiting on a yield, no run is going to report it stopped, or continue it.
      const waiting = turn.yielded;
      if (waiting) continuing.delete(turn.sessionKey);
      const abort = (client: Gateway["client"]) =>
        client.request("chat.abort", {
          sessionKey: turn.sessionKey,
          ...(turn.steers.size > 0 || waiting ? {} : { runId: turn.runId }),
        });
      const stopped = () => turn.finish({ requestId, type: "error", message: "cancelled" });
      const { url } = turn.gateway;
      const reset = resets;
      void abort(turn.gateway.client).then(
        () => waiting && stopped(),
        async (error: unknown) => {
          stopped();
          if (error instanceof GatewayProtocolRequestError) return;
          // On a connection that just dropped, the run goes on: ask again once the gateway is back.
          for (let attempt = 0; attempt < 120; attempt++) {
            await sleep(RECONNECT_DELAYS_MS[Math.min(attempt, RECONNECT_DELAYS_MS.length - 1)]);
            if (reset !== resets) return;
            try {
              const g = await gateway({ ...OPENCLAW_DEFAULTS, url });
              if (reset !== resets) return;
              return void (await abort(g.client));
            } catch (retry) {
              if (retry instanceof GatewayProtocolRequestError) return;
              if (retry instanceof Error && retry.message === "not_configured") return;
            }
          }
        },
      );
    },

    async steer(requestId, input) {
      const turn = turns.get(requestId);
      if (!turn) return false;
      // What a call asked of the agent takes nothing once the call is over: the message waits for it.
      if (calls.isCallWork(turn.runId)) return false;
      // A message sent after a hand-off starts a turn of its own; the
      // continuation, when it comes, is a run the agent started.
      if (turn.yielded) {
        continuing.delete(turn.sessionKey);
        turn.finish({ requestId, type: "done", responseId: null });
        return false;
      }
      // The gateway runs a send under its key: the turn owns it before its message
      // row can arrive, which would otherwise read as one sent from elsewhere.
      const key = crypto.randomUUID();
      turn.steers.add(key);
      try {
        const sent = await sendAsOwner(
          turn.gateway,
          { sessionKey: turn.sessionKey, message: input, idempotencyKey: key, queueMode: "steer" },
          toolDevice,
        );
        if (sent.runId) turn.steers.add(sent.runId);
        return true;
      } catch {
        turn.steers.delete(key);
        return false;
      }
    },

    async respondApproval(requestId, approvalId, decision) {
      const turn = turns.get(requestId);
      const owner = approvals.get(approvalId);
      if (!turn || owner?.requestId !== requestId) return;
      await turn.gateway.client.request(owner.kind ? "approval.resolve" : "exec.approval.resolve", {
        id: approvalId,
        decision: DECISIONS[decision],
        ...(owner.kind ? { kind: owner.kind } : {}),
      });
      approvals.delete(approvalId);
      turn.emit({ requestId, type: "approvalResolved", approvalId });
    },

    async answerQuestion(requestId, questionId, answers) {
      const turn = turns.get(requestId);
      if (!turn || questions.get(questionId)?.requestId !== requestId) return;
      await turn.gateway.client.request(
        "question.resolve",
        answers ? { id: questionId, answers: { answers } } : { id: questionId, cancel: true },
      );
      questions.delete(questionId);
      turn.emit({ requestId, type: "questionResolved", questionId });
    },

    async listSkills() {
      return [];
    },

    async retitle(settings, sessionId, name) {
      const g = await gateway(settings);
      const title = "title" in name ? name.title : await writeTitle(g, sessionId, name.message);
      if (title) await keepTitle(g, sessionId, title);
      return title;
    },

    async listSessions(settings, limit) {
      const g = await gateway(settings);
      const result = await g.client.request<{ sessions?: Record<string, unknown>[] }>(
        "sessions.list",
        {
          limit,
          includeDerivedTitles: true,
          includeLastMessage: true,
          excludeCron: true,
          excludeSubagents: true,
          excludeSystem: true,
        },
      );
      return (result.sessions ?? []).map((s): ChatSession => ({
        id: String(s.key),
        title:
          String(s.derivedTitle ?? s.displayName ?? s.label ?? "") ||
          (s.isMain ? "Main chat" : null),
        source: String(s.agentId ?? "openclaw"),
        lastActive: Number(s.updatedAt) || 0,
        messageCount: s.lastMessagePreview ? 1 : 0,
        preview: s.lastMessagePreview ? String(s.lastMessagePreview) : null,
      }));
    },

    async readSession(settings, sessionId) {
      const g = await gateway(settings);
      const result = await g.client.request<{ messages?: Record<string, unknown>[] }>(
        "chat.history",
        { sessionKey: sessionId, limit: 500 },
      );
      return transcript(result.messages ?? []);
    },

    async readFile(settings, sessionId, href) {
      if (!sessionId) throw new Error("Open the image from its OpenClaw chat.");
      const g = await gateway(settings);
      if (href.startsWith("otter-artifact:")) {
        const result = await g.client.request<{
          artifact: { title: string; mimeType?: string };
          data?: string;
          encoding?: string;
          url?: string;
        }>(
          "artifacts.download",
          {
            sessionKey: sessionId,
            artifactId: decodeURIComponent(href.slice("otter-artifact:".length)),
          },
          { timeoutMs: FILE_TIMEOUT_MS },
        );
        if (result.encoding === "base64" && result.data)
          return chatFile(result.artifact.title, fromBase64(result.data), result.artifact.mimeType);
        if (result.url) {
          const base = `${settings.url.replace(/^ws/i, "http").replace(/\/$/, "")}/`;
          const file = await downloadChatFile(new URL(result.url.replace(/^\//, ""), base).href);
          return {
            ...file,
            name: result.artifact.title,
            mimeType: result.artifact.mimeType || file.mimeType,
          };
        }
        throw new Error("OpenClaw hasn't made this image available to download.");
      }
      const path = chatFilePath(href);
      if (/\.(png|jpe?g|gif|webp|avif|bmp|svg)$/i.test(path)) {
        const ref = encodeURIComponent(path.split("/").pop() || "image");
        const result = await g.client.request<{
          assets: { content?: string; mimeType?: string; error?: string }[];
        }>("sessions.files.assets", { sessionKey: sessionId, path, refs: [ref] });
        const asset = result.assets[0];
        if (asset?.content !== undefined)
          return chatFile(
            path.split("/").pop() || "Image",
            fromBase64(asset.content),
            asset.mimeType,
          );
        throw new Error("OpenClaw couldn't read this image. Ask it to attach the image directly.");
      }
      // The gateway serves only files in the agent's workspace: one it wrote
      // elsewhere on its machine (/tmp, say) can't be read from here.
      const unreadable =
        "This file is outside the agent's workspace on the OpenClaw machine. Ask it to save the file in its workspace, or attach it.";
      const result = await g.client
        .request<{
          file?: { name?: string; content?: string; contentEncoding?: string; mimeType?: string };
          reason?: string;
        }>("sessions.files.get", { sessionKey: sessionId, path })
        .catch((error: unknown) => {
          throw /not found|outside/i.test(String(error)) ? new Error(unreadable) : error;
        });
      // It shares only images and text, up to 256 KB: the Otter plugin sends the rest (a PDF).
      if (result.file && result.file.content === undefined) {
        const whole = await g.client
          .request<{ file: { name: string; content: string } }>(
            "otter.files.get",
            {
              sessionKey: sessionId,
              path,
            },
            { timeoutMs: FILE_TIMEOUT_MS },
          )
          .catch((error: unknown) => {
            throw /unknown method/i.test(String(error))
              ? new Error(
                  "To open this file, update the Otter plugin on the OpenClaw gateway: openclaw plugins update @otterware/openclaw-otter",
                )
              : /not found|outside/i.test(String(error))
                ? new Error(unreadable)
                : error;
          });
        return chatFile(whole.file.name, fromBase64(whole.file.content), result.file.mimeType);
      }
      if (result.file?.content === undefined) throw new Error(unreadable);
      const bytes =
        result.file.contentEncoding === "base64"
          ? fromBase64(result.file.content)
          : utf8Encode(result.file.content);
      return chatFile(
        result.file.name || path.split("/").pop() || "Image",
        bytes,
        result.file.mimeType,
      );
    },

    async fork(settings, sessionId, before) {
      const g = await gateway(settings);
      if (!before) {
        const copy = await g.client.request<{ key: string }>("sessions.create", {
          agentId: sessionId.match(/^agent:([^:]+):/)?.[1],
          parentSessionKey: sessionId,
          fork: true,
        });
        return copy.key;
      }
      const result = await g.client.request<{ messages?: Record<string, unknown>[] }>(
        "chat.history",
        { sessionKey: sessionId, limit: 500 },
      );
      const entryId = forkEntry(result.messages ?? [], before);
      if (!entryId) throw new Error("OpenClaw doesn't have this message any more.");
      const forked = await g.client.request<{ sessionKey: string }>("sessions.fork", {
        sessionKey: sessionId,
        entryId,
      });
      return forked.sessionKey;
    },

    async browserView(settings, sessionId, { width, height, except }) {
      const g = await gateway(settings).catch((error: unknown) => {
        if (error instanceof Error && error.message === "not_configured") return null;
        throw error;
      });
      if (!g) return null;
      const historyResult = await g.client.request<{
        messages?: Record<string, unknown>[];
        sessionInfo?: Record<string, unknown>;
      }>("chat.history", { sessionKey: sessionId, limit: 200 });
      const messages = historyResult.messages ?? [];
      let forkMeta = extractForkMetadata(historyResult.sessionInfo);
      const hasLineageInHistory =
        isForkMetadata(forkMeta) || historyResult.sessionInfo?.forkedFromParent === false;
      let ownMessages = ownSessionRows(messages, forkMeta);
      // Only attach to a gateway tab owned by this session: never post a targetless /screencast
      // request that could attach to (and offer control of) another session's open tab.
      let target = sessionBrowserTargetOf(ownMessages);
      if (target.kind === "host" || isForkMetadata(forkMeta)) {
        let described: { session?: Record<string, unknown> | null } | undefined;
        try {
          described = await g.client.request<{ session?: Record<string, unknown> | null }>(
            "sessions.describe",
            { key: sessionId },
          );
        } catch {
          if (!hasLineageInHistory) {
            return { url: null, pending: true } satisfies BrowserView;
          }
        }
        const describedSession =
          described?.session &&
          typeof described.session === "object" &&
          !Array.isArray(described.session)
            ? described.session
            : undefined;
        if (!hasLineageInHistory && !describedSession) {
          return { url: null, pending: true } satisfies BrowserView;
        }
        forkMeta = extractForkMetadata(historyResult.sessionInfo, describedSession);
        if (isForkMetadata(forkMeta)) {
          const parentKey = forkParentKeyOf(forkMeta);
          const parentMessages = parentKey
            ? await g.client
                .request<{ messages?: Record<string, unknown>[] }>("chat.history", {
                  sessionKey: parentKey,
                  limit: 200,
                })
                .then((r) => r.messages ?? [])
                .catch(() => undefined)
            : undefined;
          ownMessages = ownSessionRows(messages, forkMeta, parentMessages);
          target = sessionBrowserTargetOf(ownMessages);
        }
      }
      if (target.kind === "node") {
        return {
          url: null,
          page: target.url,
          unsupported: NODE_BROWSER_UNSUPPORTED,
        } satisfies BrowserView;
      }
      if (target.kind === "pending") {
        return {
          url: null,
          page: target.url,
          pending: true,
        } satisfies BrowserView;
      }
      if (target.kind !== "host") return null;
      if (target.targetId === except) return { targetId: target.targetId, url: null };
      let screencastUnsupported: string | undefined;
      const view = await g.client
        .request<{ wsPath: string; targetId?: string; url?: string }>("browser.request", {
          method: "POST",
          path: "/screencast",
          target: "host",
          ...(target.profile ? { query: { profile: target.profile } } : {}),
          body: { targetId: target.targetId, maxWidth: width, maxHeight: height, quality: 70 },
        })
        .catch((error: unknown) => {
          if (isScreencastUnsupported(error)) {
            screencastUnsupported = screencastUnsupportedMessage(error);
            return null;
          }
          // Its tabs are cleaned up after a while, or the browser was stopped.
          if (/not running|not found|no such|closed/i.test(String(error))) return null;
          throw error;
        });
      if (screencastUnsupported) {
        return {
          url: null,
          page: target.url,
          profile: target.profile,
          unsupported: screencastUnsupported,
        } satisfies BrowserView;
      }
      if (!view) return null;
      const base = `${settings.url.replace(/\/$/, "")}/`;
      const targetId = view.targetId ?? target.targetId;
      return {
        targetId,
        url: new URL(view.wsPath.replace(/^\//, ""), base).href,
        page: view.url ?? target.url,
        profile: target.profile,
      } satisfies BrowserView;
    },

    // Through the Otter plugin on the gateway (otter.browser.*), which replays it in Chromium.
    async browserInput(settings, { targetId, profile, take, seq, events }) {
      const g = await gateway(settings);
      await g.client
        .request(
          take === undefined ? "otter.browser.input" : "otter.browser.control",
          take === undefined ? { targetId, profile, seq, events } : { targetId, profile, take },
        )
        .catch(pluginOutdated);
    },

    async browserEvents(settings, { targetId, profile, since, run, waitMs }) {
      const g = await gateway(settings);
      return g.client
        .request<BrowserEvents>(
          "otter.browser.events",
          { targetId, profile, since, run, waitMs },
          { timeoutMs: waitMs + 15_000 },
        )
        .catch(pluginOutdated);
    },

    async browserUpload(settings, { targetId, profile, files }) {
      const g = await gateway(settings);
      await g.client
        .request("otter.browser.upload", { targetId, profile, files }, { timeoutMs: 60_000 })
        .catch(pluginOutdated);
    },

    async deleteSession(settings, sessionId) {
      const g = await gateway(settings);
      await g.client.request("sessions.delete", { key: sessionId });
    },

    schedules: {
      async list(settings) {
        if (!settings.url || !(await hasCredentials())) return null;
        const g = await cronGateway(settings);
        const { defaultId } = await listAgents(await gateway(settings)).catch(() => ({
          defaultId: "main",
        }));
        return listTasks(g, defaultId);
      },
      save: async (settings, id, input) => saveTask(await cronGateway(settings), id, input),
      setEnabled: async (settings, id, enabled) =>
        setTaskEnabled(await cronGateway(settings), id, enabled),
      runNow: async (settings, id) => runTask(await cronGateway(settings), id),
      remove: async (settings, id) => removeTask(await cronGateway(settings), id),
      runs: async (settings, id, limit) => taskRuns(await cronGateway(settings), id, limit),
      runTranscript: async (settings, id, runId) =>
        transcript(await runRows(await cronGateway(settings), id, runId)),
      targets: async (settings, agent, channel) =>
        channelTargets(await cronGateway(settings), agent, channel),
      models: async (settings, agent) => taskModels(await cronGateway(settings), agent),
    },

    talk: {
      async start(settings, sessionId, emit) {
        const g = await gateway(settings).catch((error: unknown) => {
          throw new Error(CONNECT_PROBLEMS[connectError(error)] ?? CONNECT_PROBLEMS.unreachable);
        });
        const sessionKey =
          sessionId ||
          `agent:${await startingAgent(g, settings)}:otter-mail:${crypto.randomUUID()}`;
        return calls.startTalk(talkGateway(g), sessionKey, emit);
      },
      audio: calls.talkAudio,
      played: calls.talkPlayed,
      end: calls.endTalk,
    },

    watch(settings, sessions, started, read) {
      const next = new Map(sessions.map((s) => [s.id, s.since]));
      const cursors = new Map(
        sessions.flatMap((s) => (s.cursor ? [[s.id, s.cursor] as const] : [])),
      );
      const before = watching?.sessions;
      // A chat watched after the first, or whose turn was picked up again (it caught up on nothing meanwhile).
      for (const [id, since] of next) {
        const was = before?.get(id);
        if (before && (was === undefined || (was === Number.MAX_SAFE_INTEGER && since !== was)))
          fresh.add(id);
      }
      watching = { settings, sessions: next, cursors, started, read };
      if (fresh.size > 0 && watchedClient)
        void current?.ready.then(catchUpSessions).catch(() => {
          watchedClient = null;
          scheduleWatch(RECONNECT_DELAYS_MS[0]);
        });
      else void ensureWatching();
    },

    delivered(_settings, sessionKey, kind) {
      const catchUp = (settled: boolean) => {
        if (sessionKey?.startsWith("agent:") && !watching?.sessions.has(sessionKey)) {
          const prev = pointed.get(sessionKey);
          pointed.set(sessionKey, {
            settled: settled || prev?.settled === true,
            kind: kind ?? prev?.kind,
          });
        }
        catchUpNow();
      };
      catchUp(false);
      // The gateway writes a delivery into the session only once the plugin has told the relay.
      setTimeout(() => catchUp(true), DELIVERY_WRITTEN_MS);
    },

    shutdown() {
      calls.endAllTalks();
      stopWakeWatch?.();
      stopWakeWatch = null;
      watching = null;
      fresh.clear();
      pointed.clear();
      readAt.clear();
      lastRun.clear();
      clearTimeout(catchingUp);
      watchedClient = null;
      clearTimeout(rewatch);
      rewatchPending = false;
      for (const [requestId, turn] of turns)
        turn.finish({ requestId, type: "error", message: "detached" });
      disconnect();
    },
  };
}

export const openClawAgent: AgentType<OpenClawSettings> = {
  kind: "openclaw",
  displayName: "OpenClaw",
  defaults: OPENCLAW_DEFAULTS,
  fields: {
    enabled: "boolean",
    model: "string",
    disabledAgents: "strings",
    runtimeMode: "runtimeMode",
  },
  secrets: ["token", "bootstrap-token", "device-key", "device-token"],
  deviceSecrets: ["bootstrap-token", "device-key", "device-token"],
  create: createOpenClaw,
};
