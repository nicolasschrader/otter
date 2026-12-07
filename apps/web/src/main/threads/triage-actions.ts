import type { ModifyThreadParams } from "@otter/client/mail/api";
import { actedFrom } from "@otter/client/mail/archive";
import { actOn, isHandled, reopen, type TriageItem } from "@otter/client/mail/triage";
import { beginUndoGroup, registerUndo, type UndoAction } from "@otter/client/mail/undo";
import type { MessageSummary } from "@otter/client/mail/types";
import { useTriageQueue } from "./queue-store";

/** What the Threads tab's actions write through; outlives the view, as an undo may. */
export type TriageWriter = {
  /** The thread as it is now, before any write. */
  fetchThread: (accountId: string, threadId: string) => Promise<MessageSummary[]>;
  modifyThread: (params: ModifyThreadParams) => void;
  /** Threads already marked read here whose write hasn't started: until it has, pages that
      still show them unread mustn't open them again. */
  holding: Set<string>;
};

const store = () => useTriageQueue.getState();

/** The thread under the cursor as the queue holds it now, not as the last render saw it: a
    key pressed right after another acts on where that one moved the cursor. */
export function currentItem(queueKey: string): TriageItem | null {
  const { key, queue } = store();
  if (key !== queueKey) return null;
  return queue.items.find((i) => i.key === queue.cursor) ?? null;
}

function stillOpen(queueKey: string, itemKey: string): boolean {
  const { key, queue } = store();
  const item = key === queueKey ? queue.items.find((i) => i.key === itemKey) : undefined;
  return item !== undefined && !isHandled(item.state);
}

const accountOf = (item: TriageItem) => item.summary.accountId ?? "";

/** The thread open again under the cursor; redoing runs `again`. */
const reopenAction = (queueKey: string, item: TriageItem, again: () => void): UndoAction => ({
  kind: "callback",
  run: () => store().updateIfOpen(queueKey, (q) => reopen(q, item.key)),
  redo: again,
  touches: [`${accountOf(item)}/thread/${item.summary.threadId}`],
});

/** Marks the thread read. The cursor moves on at once; the undo waits for the thread's unread
    messages, read before the write so it restores exactly those. */
export function markThreadRead(writer: TriageWriter, queueKey: string, item: TriageItem): void {
  if (!(item.summary.threadUnread ?? item.summary.unread)) return;
  if (!stillOpen(queueKey, item.key)) return;
  store().updateIfOpen(queueKey, (q) => actOn(q, item.key, "read"));
  writer.holding.add(item.key);
  void writer
    .fetchThread(accountOf(item), item.summary.threadId)
    .catch(() => [] as MessageSummary[])
    .then((thread) => {
      writer.holding.delete(item.key);
      const unread = thread.filter((m) => m.unread).map((m) => m.id);
      writeRead(writer, queueKey, item, unread);
    });
}

function writeRead(writer: TriageWriter, queueKey: string, item: TriageItem, unread: string[]) {
  const accountId = accountOf(item);
  const { threadId } = item.summary;
  if (unread.length > 0) {
    const again = () => {
      store().updateIfOpen(queueKey, (q) => actOn(q, item.key, "read"));
      writeRead(writer, queueKey, item, unread);
    };
    // Mail's own mark-read keeps no undo; here it's the main action, so it does.
    registerUndo(
      {
        kind: "batch",
        actions: [
          ...unread.map((messageId): UndoAction => ({
            kind: "modifyMessage",
            params: { accountId, messageId, addLabelIds: ["UNREAD"] },
          })),
          reopenAction(queueKey, item, again),
        ],
      },
      { verb: "Marked as read", noun: "conversation" },
    );
  }
  writer.modifyThread({ accountId, threadId, removeLabelIds: ["UNREAD"] });
}

/** Archives the thread; its undo brings the thread back under the cursor. */
export function archiveThread(writer: TriageWriter, queueKey: string, item: TriageItem): void {
  if (!stillOpen(queueKey, item.key)) return;
  store().updateIfOpen(queueKey, (q) => actOn(q, item.key, "archived"));
  writeArchive(writer, queueKey, item);
}

function writeArchive(writer: TriageWriter, queueKey: string, item: TriageItem) {
  const again = () => {
    store().updateIfOpen(queueKey, (q) => actOn(q, item.key, "archived"));
    writeArchive(writer, queueKey, item);
  };
  // One undo for both: the write's own (with its toast), registered as the mutation starts in
  // this same turn, and the queue's.
  beginUndoGroup(2);
  registerUndo(reopenAction(queueKey, item, again));
  writer.modifyThread({
    accountId: accountOf(item),
    threadId: item.summary.threadId,
    removeLabelIds: ["INBOX"],
    from: actedFrom(["INBOX"]),
  });
}
