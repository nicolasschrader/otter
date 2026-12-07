import { beforeEach, expect, it, vi } from "vite-plus/test";
import type { MessageSummary } from "../types.ts";

const DAY = 86_400_000;
const NOW = 100 * DAY;

// The server's Inbox, newest first: one message a day going back 200 days.
const inbox = Array.from({ length: 200 }, (_, i) => ({ id: `m${i}`, date: NOW - i * DAY }));
const cached = new Map<string, number>();

const listIds = vi.hoisted(() => vi.fn());

vi.mock("../providers/index.ts", () => {
  const provider = {
    listIds,
    getSummaries: async (_accountId: string, ids: string[]) =>
      ids.map((id) => ({ id, date: inbox.find((m) => m.id === id)!.date })),
  };
  return {
    findProvider: () => provider,
    providerFor: () => provider,
    isSignedIn: () => true,
  };
});

vi.mock("../services/mail-store.ts", () => ({
  getSyncState: () => ({ fullSyncDone: false }),
  filterUnknownIds: (_accountId: string, ids: string[]) => ids.filter((id) => !cached.has(id)),
  upsertMessages: (_accountId: string, rows: { id: string; date: number }[]) => {
    for (const row of rows) cached.set(row.id, row.date);
  },
  getMessageDates: (_accountId: string, ids: string[]) =>
    ids.filter((id) => cached.has(id)).map((id) => ({ id, date: cached.get(id)! })),
}));

vi.mock("../services/pending-label-writes.ts", () => ({ hasPendingLabelWrites: () => false }));

let live: typeof import("./live-paging.ts");

beforeEach(async () => {
  vi.resetModules();
  cached.clear();
  listIds.mockReset();
  listIds.mockImplementation(
    async (
      _accountId: string,
      { pageToken, maxResults }: { pageToken?: string; maxResults: number },
    ) => {
      const start = pageToken ? Number(pageToken) : 0;
      const ids = inbox.slice(start, start + maxResults).map((m) => m.id);
      const next = start + maxResults;
      return { ids, nextPageToken: next < inbox.length ? String(next) : undefined };
    },
  );
  live = await import("./live-paging.ts");
});

/** The cache's Inbox mail since `since`, as the combined query reads it. */
const readSince = (since?: number) => () => ({
  messages: [...cached]
    .filter(([, date]) => since === undefined || date >= since)
    .map(([id, date]) => ({ id, date }) as MessageSummary),
  hasMore: false,
});

const sources = [{ accountId: "me@example.com", labelId: "INBOX" }];

it("stops pulling live pages once one reaches past the date filter", async () => {
  const since = NOW - 3 * DAY;
  const first = await live.pageWithLiveFill(sources, 50, readSince(since), since);
  expect(listIds).toHaveBeenCalledTimes(1);
  expect(first.messages).toHaveLength(4);
  expect(first.more).toBe(false);

  await live.pageWithLiveFill(sources, 50, readSince(since), since);
  expect(listIds).toHaveBeenCalledTimes(1);
});

it("keeps paging without a date filter, from the same cursor", async () => {
  const since = NOW - 3 * DAY;
  await live.pageWithLiveFill(sources, 50, readSince(since), since);
  const all = await live.pageWithLiveFill(sources, 60, readSince());
  expect(listIds).toHaveBeenCalledTimes(2);
  expect(all.messages).toHaveLength(100);
  expect(all.more).toBe(true);
});

it("goes on while the pages are still inside the date filter", async () => {
  const since = NOW - 80 * DAY;
  const page = await live.pageWithLiveFill(sources, 100, readSince(since), since);
  expect(listIds).toHaveBeenCalledTimes(2);
  expect(page.messages).toHaveLength(81);
  expect(page.more).toBe(false);
});

it("doesn't stop on old unread mail cached ahead of the pages", async () => {
  // Unread reconciling caches mail of any age; the newest page isn't cached yet.
  cached.set("m150", inbox[150]!.date);
  const since = NOW - 3 * DAY;
  const page = await live.pageWithLiveFill(sources, 50, readSince(since), since);
  expect(listIds).toHaveBeenCalledTimes(1);
  expect(page.messages.map((m) => m.id).sort()).toEqual(["m0", "m1", "m2", "m3"]);
});
