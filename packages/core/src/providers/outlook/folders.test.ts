import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { forgetFolders, mailboxOf, readMailbox, type Mailbox } from "./folders.ts";

const kv = new Map<string, string>();
const graph = vi.hoisted(() => vi.fn());
const graphAll = vi.hoisted(() => vi.fn());
const graphBatch = vi.hoisted(() => vi.fn());

vi.mock("../../services/mail-store.ts", () => ({
  getKv: (k: string) => kv.get(k) ?? null,
  setKv: (k: string, v: string) => void kv.set(k, v),
  countUnreadForLabel: () => 0,
  countMessagesForLabel: () => 0,
}));

vi.mock("./graph.ts", async (original) => ({
  ...(await original()),
  graph,
  graphAll,
  graphBatch,
}));

const ME = "me@contoso.test";

const existingMailbox: Mailbox = {
  wellKnown: {
    inbox: "inbox-id",
    archive: "archive-id",
    recoverableitemsdeletions: "rec-del",
    recoverableitemspurges: "rec-purge",
    recoverableitemsversions: "rec-ver",
  },
  folders: [
    {
      id: "inbox-id",
      name: "Inbox",
      parentId: null,
      unread: 1,
      total: 5,
      labelId: "INBOX",
    },
  ],
  categories: [{ name: "Important", color: "preset0" }],
};

beforeEach(() => {
  kv.clear();
  forgetFolders(ME);
  graph.mockReset();
  graphAll.mockReset();
  graphBatch.mockReset();
  kv.set(`outlookMailbox:${ME}`, JSON.stringify(existingMailbox));
  graphAll.mockResolvedValue([
    { id: "inbox-id", displayName: "Inbox", unreadItemCount: 1, totalItemCount: 5 },
  ]);
});

afterEach(() => {
  forgetFolders(ME);
});

describe("Outlook readMailbox cancellation", () => {
  it("re-throws abort errors from masterCategories and preserves cached categories", async () => {
    const deadline = new AbortController();
    graph.mockImplementation(async (_account: string, path: string) => {
      if (path === "/me/outlook/masterCategories") {
        const reason = new DOMException("The request timed out.", "TimeoutError");
        deadline.abort(reason);
        throw reason;
      }
      return {};
    });

    await expect(readMailbox(ME, { signal: deadline.signal, mark: () => {} })).rejects.toThrow(
      "timed out",
    );

    expect(mailboxOf(ME)?.categories).toEqual([{ name: "Important", color: "preset0" }]);
    const persisted = JSON.parse(kv.get(`outlookMailbox:${ME}`)!) as Mailbox;
    expect(persisted.categories).toEqual([{ name: "Important", color: "preset0" }]);
  });

  it("still falls back to empty categories on a non-abort masterCategories failure", async () => {
    graph.mockImplementation(async (_account: string, path: string) => {
      if (path === "/me/outlook/masterCategories") throw new Error("masterCategories unavailable");
      return {};
    });

    const result = await readMailbox(ME, {
      signal: new AbortController().signal,
      mark: () => {},
    });
    expect(result.categories).toEqual([]);
  });
});
