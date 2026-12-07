import { describe, expect, it } from "vite-plus/test";
import {
  actOn,
  ALL_PRESET,
  EMPTY_QUEUE,
  mergeTriage,
  newPresetId,
  parsePresets,
  presetOf,
  rangeSince,
  reopen,
  serializePresets,
  step,
  triageQueueKey,
  triageRules,
  type TriagePages,
  type TriagePreset,
  type TriageQueue,
} from "./triage.ts";
import type { MailAccount, MessageSummary } from "./types.ts";

const thread = (
  id: string,
  date: number,
  unread = true,
  accountId = "me@x.com",
): MessageSummary => ({
  id: `${id}-m`,
  accountId,
  threadId: id,
  fromName: "",
  fromEmail: "",
  to: "",
  subject: id,
  snippet: "",
  date,
  unread,
  starred: false,
  labelIds: unread ? ["INBOX", "UNREAD"] : ["INBOX"],
  hasAttachments: false,
  threadUnread: unread,
});

const pages = (messages: MessageSummary[], more: Partial<TriagePages> = {}): TriagePages => ({
  messages,
  complete: true,
  settled: true,
  unreadOnly: true,
  ...more,
});

const states = (q: TriageQueue) => q.items.map((i) => `${i.summary.threadId}:${i.state}`);
const key = (id: string) => `me@x.com:${id}`;

describe("date ranges", () => {
  const now = new Date(2026, 11, 7, 15, 30);

  it("start at local midnight", () => {
    expect(rangeSince("all", now)).toBeUndefined();
    expect(rangeSince("today", now)).toBe(new Date(2026, 11, 7).getTime());
    expect(rangeSince("7d", now)).toBe(new Date(2026, 11, 1).getTime());
    expect(rangeSince("30d", now)).toBe(new Date(2026, 10, 8).getTime());
  });

  it("hold still through the day", () => {
    expect(rangeSince("7d", new Date(2026, 11, 7, 0, 1))).toBe(rangeSince("7d", now));
    expect(rangeSince("7d", new Date(2026, 11, 8, 0, 1))).not.toBe(rangeSince("7d", now));
  });

  it("count days, not hours, across a clock change", () => {
    const afterChange = new Date(2026, 2, 30, 9);
    expect(new Date(rangeSince("7d", afterChange)!).getDate()).toBe(24);
    expect(new Date(rangeSince("7d", afterChange)!).getHours()).toBe(0);
  });
});

describe("filter rules", () => {
  const accounts = [
    { id: "Me@Gmail.com", email: "Me@Gmail.com", name: "" },
    { id: "work@x.com", email: "work@x.com", name: "" },
    { id: "gone@x.com", email: "gone@x.com", name: "", signedOut: true },
  ] as MailAccount[];

  it("take every signed-in mailbox when none is picked", () => {
    expect(triageRules(ALL_PRESET, accounts)).toEqual([
      { accountId: "Me@Gmail.com", allOf: ["INBOX", "UNREAD"], noneOf: [] },
      { accountId: "work@x.com", allOf: ["INBOX", "UNREAD"], noneOf: [] },
    ]);
  });

  it("match mailboxes in any case and drop the ones not here", () => {
    const preset: TriagePreset = {
      id: "p-1",
      name: "Personal",
      mailboxes: ["me@gmail.com", "nobody@x.com"],
      range: "7d",
      unreadOnly: false,
    };
    expect(triageRules(preset, accounts)).toEqual([
      { accountId: "Me@Gmail.com", allOf: ["INBOX"], noneOf: [] },
    ]);
  });
});

describe("saved filters", () => {
  it("survive their preference", () => {
    const presets: TriagePreset[] = [
      { id: newPresetId(), name: "Work", mailboxes: ["work@x.com"], range: "7d", unreadOnly: true },
      { id: newPresetId(), name: "Everything", mailboxes: [], range: "all", unreadOnly: false },
    ];
    expect(parsePresets(serializePresets(presets))).toEqual(presets);
  });

  it("get ids a URL can't take for something else", () => {
    const id = newPresetId();
    expect(id).toMatch(/^p-[a-z0-9]+$/);
    expect(presetOf(id, [])).toBeNull();
    expect(presetOf("all", [])).toBe(ALL_PRESET);
  });

  it("leave out what's malformed", () => {
    expect(parsePresets(null)).toEqual([]);
    expect(parsePresets("not json")).toEqual([]);
    expect(parsePresets('{"id":"p-1"}')).toEqual([]);
    expect(
      parsePresets(
        JSON.stringify([
          { id: "search", name: "Reserved" },
          { id: "all", name: "Reserved" },
          { id: "p-1", name: "  " },
          { id: "p-2", name: " Odd ", mailboxes: ["a@x.com", 4, "a@x.com"], range: "year" },
          { id: "p-2", name: "Twice" },
          null,
        ]),
      ),
    ).toEqual([{ id: "p-2", name: "Odd", mailboxes: ["a@x.com"], range: "all", unreadOnly: true }]);
  });
});

describe("the queue", () => {
  const start = () =>
    mergeTriage(EMPTY_QUEUE, pages([thread("a", 30), thread("b", 20), thread("c", 10)]));

  it("keeps the order threads first came in, adding new ones at the end", () => {
    const q = mergeTriage(
      start(),
      pages([thread("new", 40), thread("c", 10), thread("a", 30)], { complete: false }),
    );
    expect(q.items.map((i) => i.summary.threadId)).toEqual(["a", "b", "c", "new"]);
    expect(q.cursor).toBe(key("a"));
  });

  it("skips: the thread stays open to see, the cursor goes on", () => {
    const q = actOn(start(), key("a"), "skipped");
    expect(states(q)).toEqual(["a:skipped", "b:open", "c:open"]);
    expect(q.cursor).toBe(key("b"));
    // Still unread in the pages: a skip never leaves.
    expect(
      states(mergeTriage(q, pages([thread("a", 30), thread("b", 20), thread("c", 10)]))),
    ).toEqual(states(q));
  });

  it("steps over handled threads but stops on skipped ones", () => {
    let q = actOn(start(), key("a"), "skipped");
    q = actOn(q, key("b"), "read");
    expect(q.cursor).toBe(key("c"));
    expect(step(q, -1).cursor).toBe(key("a"));
    expect(step(step(q, -1), 1).cursor).toBe(key("c"));
    expect(step(q, 1).cursor).toBe(key("c"));
  });

  it("ends with no cursor once every thread is handled, and goes back from there", () => {
    let q = actOn(start(), key("a"), "read");
    q = actOn(q, key("b"), "archived");
    q = actOn(q, key("c"), "skipped");
    expect(q.cursor).toBeNull();
    expect(step(q, -1).cursor).toBe(key("c"));
  });

  it("wraps to an open thread above after acting on the last one", () => {
    const q = actOn(step(step(start(), 1), 1), key("c"), "read");
    expect(q.cursor).toBe(key("a"));
  });

  it("ignores pages fetched before a write settled", () => {
    const q = actOn(start(), key("a"), "read");
    // A refetch from before the write still shows the thread unread.
    const stale = mergeTriage(
      q,
      pages([thread("a", 30), thread("b", 20), thread("c", 10)], { settled: false }),
    );
    expect(states(stale)).toEqual(["a:read", "b:open", "c:open"]);
  });

  it("opens a read thread again once settled pages show it unread (undo)", () => {
    const q = actOn(start(), key("a"), "read");
    const after = mergeTriage(q, pages([thread("b", 20), thread("c", 10)]));
    expect(states(after)).toEqual(["a:read", "b:open", "c:open"]);
    const undone = mergeTriage(after, pages([thread("a", 30), thread("b", 20), thread("c", 10)]));
    expect(states(undone)).toEqual(["a:open", "b:open", "c:open"]);
  });

  it("opens it at once from an undo's own callback", () => {
    const q = reopen(actOn(start(), key("b"), "read"), key("b"));
    expect(states(q)).toEqual(["a:open", "b:open", "c:open"]);
    expect(q.cursor).toBe(key("b"));
  });

  it("opens an archived thread again when it's back (undo)", () => {
    const q = actOn(start(), key("a"), "archived");
    const back = mergeTriage(q, pages([thread("a", 30), thread("b", 20), thread("c", 10)]));
    expect(states(back)[0]).toBe("a:open");
  });

  it("keeps read threads read when the filter shows read mail too", () => {
    const all = { unreadOnly: false };
    let q = mergeTriage(EMPTY_QUEUE, pages([thread("a", 30), thread("b", 20, false)], all));
    expect(states(q)).toEqual(["a:open", "b:open"]);
    q = actOn(q, key("a"), "read");
    q = mergeTriage(q, pages([thread("a", 30, false), thread("b", 20, false)], all));
    expect(states(q)).toEqual(["a:read", "b:open"]);
    q = mergeTriage(q, pages([thread("a", 31, true), thread("b", 20, false)], all));
    expect(states(q)[0]).toBe("a:open");
  });

  it("marks what was handled elsewhere (another device, Mail, a redo)", () => {
    let q = mergeTriage(start(), pages([thread("a", 30), thread("c", 10)]));
    expect(states(q)).toEqual(["a:open", "b:gone", "c:open"]);
    q = mergeTriage(q, pages([thread("a", 30, false), thread("c", 10)]));
    expect(states(q)[0]).toBe("a:read");
    expect(q.cursor).toBe(key("c"));
  });

  it("only takes a missing thread as gone where the loaded pages reach", () => {
    // New mail on top pushed b and c past the first page.
    const q = mergeTriage(
      start(),
      pages([thread("n1", 50), thread("n2", 45), thread("a", 30)], { complete: false }),
    );
    expect(states(q).slice(0, 3)).toEqual(["a:open", "b:open", "c:open"]);
    const nothing = mergeTriage(start(), pages([], { complete: false }));
    expect(states(nothing)).toEqual(["a:open", "b:open", "c:open"]);
  });
});

describe("the queue's key", () => {
  const work: TriagePreset = {
    id: "p-work",
    name: "Work",
    mailboxes: ["Work@x.com", "me@x.com"],
    range: "7d",
    unreadOnly: true,
  };
  const since = new Date(2026, 11, 1).getTime();

  it("holds for the same filter, whatever the mailboxes' order or case", () => {
    const same = { ...work, name: "Renamed", mailboxes: ["ME@x.com", "work@x.com"] };
    expect(triageQueueKey(same, since)).toBe(triageQueueKey(work, since));
  });

  it("changes when the filter does, or its range moves on at midnight", () => {
    const base = triageQueueKey(work, since);
    expect(triageQueueKey({ ...work, mailboxes: ["work@x.com"] }, since)).not.toBe(base);
    expect(triageQueueKey({ ...work, range: "30d" }, since)).not.toBe(base);
    expect(triageQueueKey({ ...work, unreadOnly: false }, since)).not.toBe(base);
    expect(triageQueueKey(work, new Date(2026, 11, 2).getTime())).not.toBe(base);
  });

  it("holds through midnight for all time", () => {
    expect(triageQueueKey(ALL_PRESET, rangeSince("all", new Date(2026, 11, 8)))).toBe(
      triageQueueKey(ALL_PRESET, undefined),
    );
  });
});
