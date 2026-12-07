import { beforeEach, describe, expect, it } from "vite-plus/test";
import type { ModifyThreadParams } from "@otter/client/mail/api";
import {
  EMPTY_QUEUE,
  mergeTriage,
  triageQueueKey,
  type TriagePreset,
} from "@otter/client/mail/triage";
import {
  clearUndo,
  isPureMarkRead,
  registerRedo,
  registerUndo,
  takeRedo,
  takeUndo,
  type UndoAction,
} from "@otter/client/mail/undo";
import type { MessageSummary } from "@otter/client/mail/types";
import { useTriageQueue } from "./queue-store";
import { archiveThread, currentItem, markThreadRead, type TriageWriter } from "./triage-actions";

const message = (threadId: string, n: number, unread = true): MessageSummary => ({
  id: `${threadId}-${n}`,
  accountId: "me@x.com",
  threadId,
  fromName: "",
  fromEmail: "",
  to: "",
  subject: threadId,
  snippet: "",
  date: 100 - n,
  unread,
  starred: false,
  labelIds: unread ? ["INBOX", "UNREAD"] : ["INBOX"],
  hasAttachments: false,
  threadUnread: unread,
});

const preset: TriagePreset = {
  id: "p-work",
  name: "Work",
  mailboxes: [],
  range: "all",
  unreadOnly: true,
};
const KEY = triageQueueKey(preset, undefined);
const settledPages = (messages: MessageSummary[]) => ({
  messages,
  complete: true,
  settled: true,
  unreadOnly: true,
});

const queue = () => useTriageQueue.getState().queue;
const states = () => queue().items.map((i) => `${i.summary.threadId}:${i.state}`);
const cursorThread = () => currentItem(KEY)?.summary.threadId ?? null;

/** Like the app's undo runner, minus the mail: an undo runs its callbacks. */
function runCallbacks(action: UndoAction | null) {
  if (action?.kind === "callback") action.run();
  if (action?.kind === "batch") for (const a of action.actions) runCallbacks(a);
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

let writes: ModifyThreadParams[];
let pending: ((thread: MessageSummary[]) => void)[];
let writer: TriageWriter;

beforeEach(() => {
  clearUndo();
  writes = [];
  pending = [];
  writer = {
    fetchThread: () => new Promise((resolve) => pending.push(resolve)),
    // Like useModifyThread: anything but a plain mark-read registers its own undo.
    modifyThread: (params) => {
      writes.push(params);
      if (isPureMarkRead(params.addLabelIds, params.removeLabelIds)) return;
      registerUndo(
        {
          kind: "modifyThread",
          params: { ...params, addLabelIds: params.removeLabelIds, removeLabelIds: [] },
        },
        { verb: "Archived", noun: "conversation" },
      );
    },
    holding: new Set(),
  };
  useTriageQueue.setState({ key: null, queue: EMPTY_QUEUE });
  useTriageQueue
    .getState()
    .update(KEY, () =>
      mergeTriage(EMPTY_QUEUE, settledPages([message("a", 1), message("b", 2), message("c", 3)])),
    );
});

describe("mark as read", () => {
  it("moves the cursor on before the thread is read back, so the next key hits the next thread", async () => {
    markThreadRead(writer, KEY, currentItem(KEY)!);
    expect(cursorThread()).toBe("b");
    expect(writer.holding.has("me@x.com:a")).toBe(true);
    expect(writes).toEqual([]);

    archiveThread(writer, KEY, currentItem(KEY)!);
    // The same thread again (a click on it, a key from an older render) does nothing.
    markThreadRead(writer, KEY, queue().items[0]!);
    expect(states()).toEqual(["a:read", "b:archived", "c:open"]);
    expect(cursorThread()).toBe("c");

    pending[0]!([message("a", 1), message("a", 2, false)]);
    await settle();
    expect(pending).toHaveLength(1);
    expect(writer.holding.size).toBe(0);
    expect(writes.map((w) => `${w.threadId}:${w.removeLabelIds?.join()}`)).toEqual([
      "b:INBOX",
      "a:UNREAD",
    ]);
  });

  it("undoes to the thread under the cursor, and redoes as read, not handled elsewhere", async () => {
    markThreadRead(writer, KEY, currentItem(KEY)!);
    pending[0]!([message("a", 1), message("a", 2)]);
    await settle();

    const undo = takeUndo();
    expect(
      undo?.kind === "batch" && undo.actions.filter((a) => a.kind === "modifyMessage"),
    ).toHaveLength(2);
    runCallbacks(undo);
    expect(states()).toEqual(["a:open", "b:open", "c:open"]);
    expect(cursorThread()).toBe("a");

    registerRedo(undo!);
    // Only the action again: its mail inverses alongside would write twice.
    const redo = takeRedo();
    expect(redo?.kind).toBe("callback");
    runCallbacks(redo);
    expect(states()).toEqual(["a:read", "b:open", "c:open"]);
    expect(writes.filter((w) => w.threadId === "a")).toHaveLength(2);

    // Read now, the thread leaves the filter's pages: it stays "Marked as read".
    useTriageQueue
      .getState()
      .update(KEY, (q) => mergeTriage(q, settledPages([message("b", 2), message("c", 3)])));
    expect(states()).toEqual(["a:read", "b:open", "c:open"]);
    // And can be undone again.
    expect(takeUndo()?.kind).toBe("batch");
  });
});

describe("archive", () => {
  it("undoes in one step: the mail back, and the thread back under the cursor", () => {
    archiveThread(writer, KEY, currentItem(KEY)!);
    expect(cursorThread()).toBe("b");

    const undo = takeUndo();
    expect(takeUndo()).toBeNull();
    expect(undo?.kind === "batch" && undo.actions.map((a) => a.kind)).toEqual([
      "callback",
      "modifyThread",
    ]);
    runCallbacks(undo);
    expect(states()).toEqual(["a:open", "b:open", "c:open"]);
    expect(cursorThread()).toBe("a");

    registerRedo(undo!);
    // Only the action again: its mail inverses alongside would write twice.
    const redo = takeRedo();
    expect(redo?.kind).toBe("callback");
    runCallbacks(redo);
    expect(states()).toEqual(["a:archived", "b:open", "c:open"]);
    expect(writes.map((w) => w.threadId)).toEqual(["a", "a"]);
    expect(takeUndo()?.kind).toBe("batch");
  });
});

describe("the queue", () => {
  it("starts over when the filter changes, instead of calling its threads handled elsewhere", () => {
    const narrower = triageQueueKey({ ...preset, mailboxes: ["other@x.com"] }, undefined);
    useTriageQueue
      .getState()
      .update(narrower, (q) => mergeTriage(q, settledPages([message("x", 1)])));
    expect(states()).toEqual(["x:open"]);
  });
});
