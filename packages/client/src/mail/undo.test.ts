import { expect, it } from "vite-plus/test";
import {
  registerRedo,
  registersUndo,
  registerUndo,
  takeRedo,
  takeUndo,
  type UndoAction,
} from "./undo.ts";

it("redoes the Threads tab's mark-read as mark-reads that wait for no undo", () => {
  let reopened = 0;
  const undo: UndoAction = {
    kind: "batch",
    actions: [
      {
        kind: "modifyMessage",
        params: { accountId: "a", messageId: "1", addLabelIds: ["UNREAD"] },
      },
      {
        kind: "modifyMessage",
        params: { accountId: "a", messageId: "2", addLabelIds: ["UNREAD"] },
      },
      { kind: "callback", run: () => reopened++ },
    ],
  };
  registerUndo(undo);
  const taken = takeUndo();
  expect(taken).toBe(undo);
  if (taken?.kind === "batch") for (const a of taken.actions) if (a.kind === "callback") a.run();
  expect(reopened).toBe(1);

  registerRedo(undo);
  const redo = takeRedo();
  expect(redo).toEqual({
    kind: "batch",
    actions: [
      {
        kind: "modifyMessage",
        params: {
          accountId: "a",
          messageId: "1",
          addLabelIds: undefined,
          removeLabelIds: ["UNREAD"],
        },
      },
      {
        kind: "modifyMessage",
        params: {
          accountId: "a",
          messageId: "2",
          addLabelIds: undefined,
          removeLabelIds: ["UNREAD"],
        },
      },
    ],
  });
  expect(redo?.kind === "batch" && redo.actions.filter(registersUndo)).toEqual([]);
});

it("counts what registers its own undo", () => {
  expect(
    registersUndo({
      kind: "modifyThread",
      params: { accountId: "a", threadId: "t", removeLabelIds: ["INBOX"] },
    }),
  ).toBe(true);
  expect(registersUndo({ kind: "callback", run: () => {} })).toBe(false);
  expect(registersUndo({ kind: "trashThread", params: { accountId: "a", threadId: "t" } })).toBe(
    true,
  );
});

it("redoes a batch whose callback says how as just that callback", () => {
  const redone: string[] = [];
  const undo: UndoAction = {
    kind: "batch",
    actions: [
      {
        kind: "modifyMessage",
        params: { accountId: "a", messageId: "1", addLabelIds: ["UNREAD"] },
      },
      { kind: "callback", run: () => {}, redo: () => redone.push("again") },
    ],
  };
  registerUndo(undo);
  expect(takeUndo()).toBe(undo);
  registerRedo(undo);
  const redo = takeRedo();
  expect(redo?.kind).toBe("callback");
  if (redo?.kind === "callback") redo.run();
  expect(redone).toEqual(["again"]);
});

it("retires a redo callback when a newer action changes what it touches", () => {
  const undo: UndoAction = {
    kind: "callback",
    run: () => {},
    redo: () => {},
    touches: ["a/thread/t"],
  };
  registerUndo(undo);
  registerRedo(takeUndo()!);
  registerUndo({
    kind: "modifyThread",
    params: { accountId: "a", threadId: "t", addLabelIds: ["INBOX"] },
  });
  expect(takeRedo()).toBeNull();
});
