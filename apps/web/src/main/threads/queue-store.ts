import { create } from "zustand";
import { EMPTY_QUEUE, type TriageQueue } from "@otter/client/mail/triage";

/** The Threads tab's queue for the filter open (`triageQueueKey`): kept while you look
    elsewhere, started over with another filter or a changed one. */
type QueueStore = {
  key: string | null;
  queue: TriageQueue;
  update: (key: string, change: (queue: TriageQueue) => TriageQueue) => void;
  /** Changes the queue only if it's still `key`'s: an undo from a filter left since. */
  updateIfOpen: (key: string, change: (queue: TriageQueue) => TriageQueue) => void;
};

export const useTriageQueue = create<QueueStore>((set) => ({
  key: null,
  queue: EMPTY_QUEUE,
  update: (key, change) =>
    set((s) => {
      const queue = change(s.key === key ? s.queue : EMPTY_QUEUE);
      return queue === s.queue && s.key === key ? s : { key, queue };
    }),
  updateIfOpen: (key, change) => set((s) => (s.key === key ? { queue: change(s.queue) } : s)),
}));
