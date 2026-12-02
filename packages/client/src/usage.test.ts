import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import type { UsageTransport } from "./usage.ts";

const storage = new Map<string, string>();
const listeners = new Map<string, (params: unknown) => void>();
const invoke = vi.fn();
const send = vi.fn();
const stop = vi.fn();

type Usage = typeof import("./usage.ts");

const app: UsageTransport["app"] = {
  app: "otter",
  platform: "mac",
  version: "1.2.3",
  channel: "stable",
};

async function load(choice: boolean | null | "pending" = true): Promise<Usage> {
  vi.resetModules();
  const { setHost } = await import("./host.ts");
  setHost({
    storage: {
      get: (key) => storage.get(key) ?? null,
      set: (key, value) => void storage.set(key, value),
    },
    focused: () => true,
    onFocusChange: () => () => {},
    onLeave: () => () => {},
    notice: () => () => {},
    agentMark: () => undefined,
    usage: { app, send, stop },
  });
  invoke.mockImplementation((channel: string) =>
    channel === "settings:get"
      ? choice === "pending"
        ? new Promise(() => {})
        : Promise.resolve({ usageAnalytics: choice })
      : Promise.resolve({}),
  );
  const usage = await import("./usage.ts");
  usage.startUsage();
  await Promise.resolve();
  return usage;
}

const sentEvents = () => send.mock.calls.map(([, event]) => event as string);

beforeEach(() => {
  storage.clear();
  listeners.clear();
  invoke.mockReset();
  send.mockReset();
  stop.mockReset();
  (globalThis as { desktopBridge?: unknown }).desktopBridge = {
    invoke,
    on: (channel: string, listener: (params: unknown) => void) => {
      listeners.set(channel, listener);
      return () => listeners.delete(channel);
    },
  };
});

afterEach(() => vi.useRealTimers());

it("keeps only the event's own properties, with plain values", async () => {
  const { track } = await load();
  track("command_run", {
    command: "compose",
    // Not the event's, or not a plain word: an address, a URL, text.
    ...({ email: "you@example.com", subject: "Hello" } as object),
  } as { command: string });
  track("command_run", { command: "mailbox:you@example.com" });
  track("app_opened", {
    gmail: "2-3",
    agent_kinds: ["codex", "claude", "a name with spaces", "https://x.dev/y"],
    mail_layout: "split",
  });

  expect(send.mock.calls).toEqual([
    [expect.any(String), "command_run", { ...app, command: "compose" }],
    [expect.any(String), "command_run", { ...app }],
    [
      expect.any(String),
      "app_opened",
      { ...app, gmail: "2-3", agent_kinds: ["claude", "codex"], mail_layout: "split" },
    ],
  ]);
});

it("counts only the settings that are switches or choices", async () => {
  const { trackSetting } = await load();
  trackSetting("otter:mail-layout", "split");
  trackSetting("otter:full-width-rows", "true");
  trackSetting("calendarReminders", false);
  trackSetting("otter:themes:v1", "{}");
  trackSetting("readLanguages", ["en"]);
  trackSetting("otter:interface-font-size", "16");

  expect(send.mock.calls.map(([, , p]) => [p.setting, p.value])).toEqual([
    ["otter:mail-layout", "split"],
    ["otter:full-width-rows", true],
    ["calendarReminders", false],
  ]);
});

it("sends nothing and keeps no id until the user says yes", async () => {
  const { track } = await load(null);
  track("search");
  track("app_opened");
  expect(send).not.toHaveBeenCalled();
  expect(storage.get("otter:usage")).toBeUndefined();
});

it("sends nothing after the user says no, and forgets the install", async () => {
  const { track, chooseUsage } = await load(true);
  track("search");
  expect(storage.get("otter:usage")).toContain('"id"');

  await chooseUsage(false);
  track("search");

  expect(sentEvents()).toEqual(["search"]);
  expect(stop).toHaveBeenCalledOnce();
  expect(storage.get("otter:usage")).toBe("");
  expect(invoke).toHaveBeenCalledWith("settings:set", { usageAnalytics: false });
});

it("holds what happens before the choice is known, and drops it on no", async () => {
  const { track } = await load("pending");
  track("search");
  listeners.get("settings:changed")?.({ usageAnalytics: false });
  expect(send).not.toHaveBeenCalled();
});

it("sends what it held once the choice is a yes", async () => {
  const { track } = await load("pending");
  track("search");
  expect(send).not.toHaveBeenCalled();
  listeners.get("settings:changed")?.({ usageAnalytics: true });
  expect(sentEvents()).toEqual(["search"]);
});

it("sends the heartbeat at most once a day", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 2, 9));
  const first = await load();
  first.track("app_opened");
  first.track("app_opened");
  vi.setSystemTime(new Date(2026, 11, 2, 23));
  // A relaunch the same day.
  const second = await load();
  second.track("app_opened");
  vi.setSystemTime(new Date(2026, 11, 3, 8));
  second.track("app_opened");

  expect(sentEvents()).toEqual(["app_opened", "app_opened"]);
});

it("sends each setup step once per install, and per provider", async () => {
  const { track } = await load();
  track("mailbox_added", { provider: "gmail" });
  track("mailbox_added", { provider: "gmail" });
  track("mailbox_added", { provider: "imap" });
  track("first_sync_done");
  track("first_sync_done");

  expect(sentEvents()).toEqual(["mailbox_added", "mailbox_added", "first_sync_done"]);
});

it("keeps one install id across events and launches", async () => {
  const first = await load();
  first.track("search");
  const second = await load();
  second.track("search");
  const [a, b] = send.mock.calls.map(([id]) => id as string);
  expect(a).toMatch(/^[\da-f-]{36}$/);
  expect(b).toBe(a);
});

it("rebuilds an SDK's event from what's allowed, and drops its own", async () => {
  const { anonymousEvent } = await load();
  expect(anonymousEvent({ event: "$pageview", properties: {} }, "install")).toBeNull();
  expect(anonymousEvent({ event: "$exception", properties: {} }, "install")).toBeNull();
  expect(anonymousEvent({ event: "search", properties: {} }, "")).toBeNull();
  const event = anonymousEvent(
    {
      event: "search",
      properties: {
        token: "phc_x",
        distinct_id: "sdk-made",
        $current_url: "https://otter.otterware.app/mail/you@gmail.com/INBOX/1",
        $device_name: "Someone's iPhone",
        $lib: "web",
        app: "otter",
        command: "compose",
      },
      $set: { email: "you@example.com" },
    },
    "install",
  );
  expect(event).toEqual({
    event: "search",
    properties: {
      token: "phc_x",
      distinct_id: "install",
      $process_person_profile: false,
      $geoip_disable: true,
      $lib: "web",
      app: "otter",
      command: "compose",
    },
  });
});

it("never fails the action it counts", async () => {
  const { track } = await load();
  const full = vi.spyOn(storage, "set").mockImplementation(() => {
    throw new DOMException("Storage is full", "QuotaExceededError");
  });
  expect(() => track("message_sent")).not.toThrow();
  full.mockRestore();
});
