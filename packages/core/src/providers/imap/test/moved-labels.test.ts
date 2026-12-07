import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { Platform, SqlDatabase } from "../../../platform.ts";
import type { MessageSummary } from "../../../types.ts";

let database: DatabaseSync;

const summary = (id: string, labelIds: string[]): MessageSummary => ({
  id,
  threadId: id,
  subject: "Hello",
  fromEmail: "them@example.com",
  fromName: "Them",
  to: "me@example.com",
  snippet: "Hi",
  date: 1,
  unread: labelIds.includes("UNREAD"),
  starred: labelIds.includes("STARRED"),
  labelIds,
  hasAttachments: false,
});

beforeEach(() => {
  vi.resetModules();
  database = new DatabaseSync(":memory:");
});

afterEach(() => {
  database.close();
});

describe("gmail:getCachedLabelIds for moved IMAP messages", () => {
  it("resolves a moved-to-Trash IMAP message to TRASH via its pre-move ID within the same account", async () => {
    const { setPlatform } = await import("../../../platform.ts");
    const files = new Map<string, string>();
    setPlatform({
      database: () => database as unknown as SqlDatabase,
      broadcast: () => {},
      onResume: () => () => {},
      log: () => {},
      files: {
        read: async (name: string) => files.get(name) ?? null,
        write: async (name: string, content: string) => void files.set(name, content),
        remove: async (name: string) => void files.delete(name),
      },
    } as unknown as Platform);

    const accountStore = await import("../../../services/account-store.ts");
    const mailStore = await import("../../../services/mail-store.ts");
    const { rememberMove } = await import("../reads.ts");
    const { registerMailHandlers } = await import("../../../handlers/mail.ts");
    const { registeredHandlers } = await import("../../../ipc.ts");

    const accountA = "imap:alice@imap.test";
    const accountB = "imap:bob@imap.test";
    await accountStore.addAccount({
      id: accountA,
      email: "alice@imap.test",
      name: "Alice",
      provider: "imap",
      imap: {
        username: "alice",
        imap: { host: "imap.example.test", port: 993, security: "tls" },
        smtp: { host: "smtp.example.test", port: 465, security: "tls" },
      },
    });
    await accountStore.addAccount({
      id: accountB,
      email: "bob@imap.test",
      name: "Bob",
      provider: "imap",
      imap: {
        username: "bob",
        imap: { host: "imap.example.test", port: 993, security: "tls" },
        smtp: { host: "smtp.example.test", port: 465, security: "tls" },
      },
    });

    const preMoveId = "100:42:INBOX";
    const trashId = "200:7:Trash";

    mailStore.upsertMessages(accountA, [summary(preMoveId, ["INBOX", "UNREAD"])]);
    mailStore.upsertMessages(accountB, [summary(preMoveId, ["INBOX", "UNREAD"])]);

    // Simulate imap/writes.ts moving accountA's message to Trash (rename + rememberMove).
    mailStore.renameMessage(accountA, preMoveId, trashId, ["TRASH", "UNREAD"]);
    rememberMove(accountA, preMoveId, trashId);

    registerMailHandlers();
    const getCachedLabelIds = registeredHandlers().get("gmail:getCachedLabelIds")!;

    // Account A's pre-move notification ID resolves to the moved Trash row's labels.
    expect(getCachedLabelIds({ accountId: accountA, messageId: preMoveId })).toEqual([
      "TRASH",
      "UNREAD",
    ]);
    // Account B shares the same pre-move IMAP ID string but must NOT inherit account A's move.
    expect(getCachedLabelIds({ accountId: accountB, messageId: preMoveId })).toEqual([
      "INBOX",
      "UNREAD",
    ]);
  });
});
