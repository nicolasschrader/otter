import type { MailAccount, MessageSummary, ViewRule } from "./types.ts";

export type TriageRange = "all" | "today" | "7d" | "30d";

export const TRIAGE_RANGES: { range: TriageRange; label: string }[] = [
  { range: "all", label: "All time" },
  { range: "today", label: "Today" },
  { range: "7d", label: "Last 7 days" },
  { range: "30d", label: "Last 30 days" },
];

/** A saved filter of the Threads tab. `mailboxes` (account ids) empty: every mailbox. */
export type TriagePreset = {
  id: string;
  name: string;
  mailboxes: string[];
  range: TriageRange;
  unreadOnly: boolean;
};

export const ALL_PRESET: TriagePreset = {
  id: "all",
  name: "All mailboxes",
  mailboxes: [],
  range: "all",
  unreadOnly: true,
};

/** Saved filters' ids carry a prefix: they're a URL segment, where `all` and `search` mean
    something else. */
const PRESET_ID = /^p-[a-z0-9]+$/;

export function newPresetId(): string {
  return `p-${Math.random().toString(36).slice(2, 10) || "0"}`;
}

export const presetOf = (id: string, presets: TriagePreset[]): TriagePreset | null =>
  id === ALL_PRESET.id ? ALL_PRESET : (presets.find((p) => p.id === id) ?? null);

/** Which queue a filter fills: editing the filter, or its range moving on at midnight, starts a
    new one, so threads that merely stopped matching don't show as handled elsewhere. */
export function triageQueueKey(preset: TriagePreset, since: number | undefined): string {
  const mailboxes = preset.mailboxes.map((m) => m.toLowerCase()).toSorted();
  return JSON.stringify([preset.id, mailboxes, preset.range, preset.unreadOnly, since ?? null]);
}

/** Where a range starts: the start of a local day, so it holds still through the day. */
export function rangeSince(range: TriageRange, now: Date): number | undefined {
  if (range === "all") return undefined;
  const back = range === "today" ? 0 : range === "7d" ? 6 : 29;
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - back).getTime();
}

/** The combined view's rules for a filter: its mailboxes' Inbox, unread unless it says not.
    Mailboxes match by address in any case; ones not here (or signed out) drop out. */
export function triageRules(preset: TriagePreset, accounts: MailAccount[]): ViewRule[] {
  const wanted = new Set(preset.mailboxes.map((id) => id.toLowerCase()));
  return accounts
    .filter((a) => !a.signedOut && (wanted.size === 0 || wanted.has(a.id.toLowerCase())))
    .map((a) => ({
      accountId: a.id,
      allOf: preset.unreadOnly ? ["INBOX", "UNREAD"] : ["INBOX"],
      noneOf: [],
    }));
}

const RANGES = new Set<string>(TRIAGE_RANGES.map((r) => r.range));

/** Saved filters from their synced preference; anything malformed is left out. */
export function parsePresets(raw: string | null): TriagePreset[] {
  let value: unknown;
  try {
    value = JSON.parse(raw ?? "[]");
  } catch {
    return [];
  }
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const presets: TriagePreset[] = [];
  for (const entry of value as unknown[]) {
    if (!entry || typeof entry !== "object") continue;
    const { id, name, mailboxes, range, unreadOnly } = entry as Record<string, unknown>;
    if (typeof id !== "string" || !PRESET_ID.test(id) || seen.has(id)) continue;
    if (typeof name !== "string" || !name.trim()) continue;
    seen.add(id);
    presets.push({
      id,
      name: name.trim(),
      mailboxes: Array.isArray(mailboxes)
        ? [...new Set(mailboxes.filter((m): m is string => typeof m === "string"))]
        : [],
      range: typeof range === "string" && RANGES.has(range) ? (range as TriageRange) : "all",
      unreadOnly: unreadOnly !== false,
    });
  }
  return presets;
}

export const serializePresets = (presets: TriagePreset[]): string => JSON.stringify(presets);

/**
 * The session's queue: each thread once, in the order it first showed up, so nothing moves
 * under the cursor. Read and archived threads stay as a folded row (their undo is beside
 * them); skipped ones stay open, only marked; `gone` ones were handled elsewhere.
 */
export type TriageState = "open" | "skipped" | "read" | "archived" | "gone";

export type TriageItem = { key: string; summary: MessageSummary; state: TriageState };

export type TriageQueue = { items: TriageItem[]; cursor: string | null };

export const EMPTY_QUEUE: TriageQueue = { items: [], cursor: null };

export const triageKey = (m: Pick<MessageSummary, "accountId" | "threadId">) =>
  `${m.accountId ?? ""}:${m.threadId}`;

export const isHandled = (state: TriageState) =>
  state === "read" || state === "archived" || state === "gone";

/** What the filter's pages say now. */
export type TriagePages = {
  messages: MessageSummary[];
  /** No page is left to load: a thread missing from them doesn't match anymore. */
  complete: boolean;
  /** Fetched after every write so far settled: no optimistic or older data. Only settled
      pages may move a thread between open and handled. */
  settled: boolean;
  unreadOnly: boolean;
};

const unreadOf = (m: MessageSummary) => m.threadUnread ?? m.unread;

function settle(
  item: TriageItem,
  seen: MessageSummary | undefined,
  covered: boolean,
  unreadOnly: boolean,
): TriageState {
  switch (item.state) {
    case "open":
    case "skipped":
      if (!seen) return covered ? "gone" : item.state;
      return unreadOnly && !unreadOf(seen) ? "read" : item.state;
    case "read":
      // Without unreadOnly a read thread stays in the pages: only unread mail opens it again.
      return seen && unreadOf(seen) ? "open" : "read";
    case "archived":
    case "gone":
      return seen ? "open" : item.state;
  }
}

export function mergeTriage(queue: TriageQueue, pages: TriagePages): TriageQueue {
  const byKey = new Map(pages.messages.map((m) => [triageKey(m), m]));
  const oldest = Math.min(...pages.messages.map((m) => m.date));
  const known = new Set<string>();
  const items = queue.items.map((item): TriageItem => {
    known.add(item.key);
    const seen = byKey.get(item.key);
    const covered = pages.complete || item.summary.date >= oldest;
    const state = pages.settled ? settle(item, seen, covered, pages.unreadOnly) : item.state;
    const summary = seen ?? item.summary;
    return state === item.state && summary === item.summary ? item : { ...item, summary, state };
  });
  for (const m of pages.messages) {
    const key = triageKey(m);
    if (known.has(key)) continue;
    known.add(key);
    items.push({ key, summary: m, state: "open" });
  }
  return keepCursor({ items, cursor: queue.cursor });
}

/** A cursor on a handled (or missing) thread moves on to the next open one. */
function keepCursor(queue: TriageQueue): TriageQueue {
  const at = queue.items.find((i) => i.key === queue.cursor);
  if (at && !isHandled(at.state)) return queue;
  return { ...queue, cursor: nextOpen(queue.items, queue.cursor) };
}

/** The first open thread after `from` (from the top with none), then from the top. */
function nextOpen(items: TriageItem[], from: string | null): string | null {
  const start = items.findIndex((i) => i.key === from) + 1;
  const after = items.slice(start).find((i) => i.state === "open");
  return (after ?? items.slice(0, start).find((i) => i.state === "open"))?.key ?? null;
}

/** Marks a thread read, archived or skipped, and moves the cursor to the next open one. */
export function actOn(
  queue: TriageQueue,
  key: string,
  state: "read" | "archived" | "skipped",
): TriageQueue {
  const items = queue.items.map((i) => (i.key === key ? { ...i, state } : i));
  return { items, cursor: nextOpen(items, key) };
}

/** Puts a thread back (an undo) and the cursor on it. */
export function reopen(queue: TriageQueue, key: string): TriageQueue {
  if (!queue.items.some((i) => i.key === key)) return queue;
  return {
    items: queue.items.map((i) => (i.key === key ? { ...i, state: "open" } : i)),
    cursor: key,
  };
}

const visitable = (i: TriageItem) => !isHandled(i.state);

/** The next (or previous) thread still to see, skipped ones too; with none, it stays. */
export function step(queue: TriageQueue, by: 1 | -1): TriageQueue {
  const at = queue.items.findIndex((i) => i.key === queue.cursor);
  const order =
    by === 1
      ? queue.items.slice(at + 1)
      : queue.items.slice(0, at === -1 ? queue.items.length : at).toReversed();
  const to = order.find(visitable);
  return to ? { ...queue, cursor: to.key } : queue;
}

export const moveTo = (queue: TriageQueue, key: string): TriageQueue =>
  queue.items.some((i) => i.key === key) ? { ...queue, cursor: key } : queue;
