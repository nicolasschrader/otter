import { beforeEach, expect, it, vi } from "vite-plus/test";

const stored = vi.hoisted(() => new Map<string, string>());
const listeners = vi.hoisted(() => new Set<(key: string) => void>());

vi.mock("@otter/client/preferences", () => ({
  getSyncedPreference: (key: string) => stored.get(key) ?? null,
  setSyncedPreference: (key: string, value: string) => {
    stored.set(key, value);
    for (const listener of listeners) listener(key);
  },
  onSyncedPreferenceChange: (listener: (key: string) => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
}));

import {
  deleteThreadPreset,
  saveThreadPreset,
  setThreadsLayout,
  threadPresets,
  threadsLayout,
} from "./presets";

const work = {
  id: "p-work",
  name: "Work",
  mailboxes: ["work@x.com"],
  range: "7d",
  unreadOnly: true,
} as const;

beforeEach(() => stored.clear());

it("saves filters to the synced preference and reads them back", () => {
  saveThreadPreset({ ...work, mailboxes: [...work.mailboxes] });
  saveThreadPreset({
    id: "p-all",
    name: "Today",
    mailboxes: [],
    range: "today",
    unreadOnly: false,
  });
  expect(JSON.parse(stored.get("threads:presets")!)).toHaveLength(2);
  expect(threadPresets().map((p) => p.name)).toEqual(["Work", "Today"]);

  saveThreadPreset({ ...work, mailboxes: [], name: "Work, all mailboxes" });
  expect(threadPresets().map((p) => p.name)).toEqual(["Work, all mailboxes", "Today"]);

  deleteThreadPreset("p-all");
  expect(threadPresets().map((p) => p.id)).toEqual(["p-work"]);
});

it("takes another device's filters as they arrive", () => {
  saveThreadPreset({ ...work, mailboxes: [...work.mailboxes] });
  const before = threadPresets();
  expect(threadPresets()).toBe(before);
  stored.set("threads:presets", JSON.stringify([{ ...work, name: "Renamed" }]));
  expect(threadPresets()[0]?.name).toBe("Renamed");
});

it("keeps the layout, focus unless feed was picked", () => {
  expect(threadsLayout()).toBe("focus");
  setThreadsLayout("feed");
  expect(threadsLayout()).toBe("feed");
  stored.set("threads:layout", "sideways");
  expect(threadsLayout()).toBe("focus");
});
