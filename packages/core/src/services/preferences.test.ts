import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const files = new Map<string, unknown>();
const relay = vi.fn();
const state = { relaySession: "cookie" };
vi.mock("../json-file.ts", () => ({
  readJson: async (name: string) => files.get(name),
  writeJson: async (name: string, value: unknown) => void files.set(name, value),
}));
vi.mock("../platform.ts", () => ({
  platform: () => ({ ...state, secrets: { get: async () => null, set: async () => {} } }),
}));
vi.mock("../logger.ts", () => ({ logger: { info: vi.fn(), warn: vi.fn(), failure: vi.fn() } }));
vi.mock("../ipc.ts", () => ({ broadcast: vi.fn() }));
vi.mock("./otter-account.ts", () => ({
  getOtterUser: () => ({ id: "test-user" }),
  relayRequest: (...args: unknown[]) => relay(...args),
}));
const writeKeybindings = vi.fn();
vi.mock("./keybindings-store.ts", () => ({
  readKeybindings: async () => ({ rules: [{ key: "mine" }] }),
  writeKeybindings: (value: unknown) => writeKeybindings(value),
}));
vi.mock("./mail-sync.ts", () => ({
  configureAutoSync: vi.fn(),
  followMailboxArrangement: vi.fn(),
}));
vi.mock("./account-store.ts", () => ({ listAccounts: async () => [], updateAccount: vi.fn() }));
type Patch = Record<string, unknown>;
const settings: Patch = {};
/** Runs once, as the next read of the settings happens: a change landing meanwhile. */
let duringRead: (() => void) | undefined;
const updateSettings = vi.fn(async (change: Patch | ((current: Patch) => Patch)) =>
  Object.assign(settings, typeof change === "function" ? change({ ...settings }) : change),
);
vi.mock("./settings-store.ts", () => ({
  getSettings: async () => {
    const run = duringRead;
    duringRead = undefined;
    run?.();
    return { ...settings };
  },
  updateSettings: (change: Patch | ((current: Patch) => Patch)) => updateSettings(change),
}));

beforeEach(() => {
  files.clear();
  relay.mockReset();
  state.relaySession = "cookie";
  vi.useFakeTimers();
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});
const { forgetSyncedPreferences, getUiPreferences, preferenceChanged, pullPreferences } =
  await import("./preferences");

it("waits for a new browser's account appearance before returning it", async () => {
  let resolve!: (value: unknown) => void;
  const response = {
    promise: new Promise<unknown>((done) => {
      resolve = done;
    }),
  };
  relay.mockReturnValue(response.promise);
  let ready = false;
  const loading = getUiPreferences(true).then((ui) => {
    ready = true;
    return ui;
  });
  await Promise.resolve();
  expect(ready).toBe(false);
  resolve({
    preferences: { ui: { "otter:theme-source": "dark", "otter:theme:dark": "grove" } },
  });
  expect(await loading).toEqual({ "otter:theme-source": "dark", "otter:theme:dark": "grove" });
});

it("uses cached appearance without waiting for the network", async () => {
  files.set("ui-preferences.json", { "otter:theme:dark": "ocean" });
  expect(await getUiPreferences(true)).toEqual({ "otter:theme:dark": "ocean" });
  expect(relay).not.toHaveBeenCalled();
});

it("keeps native startup local", async () => {
  state.relaySession = "bearer";
  expect(await getUiPreferences(true)).toEqual({});
  expect(relay).not.toHaveBeenCalled();
});

it("falls back to local defaults if the relay is unavailable", async () => {
  relay.mockRejectedValue(new Error("offline"));
  expect(await getUiPreferences(true)).toEqual({});
});

it("keeps a change made here until the relay has it", async () => {
  forgetSyncedPreferences();
  preferenceChanged("keybindings");
  relay.mockResolvedValueOnce({ preferences: { keybindings: [{ key: "older" }] } });
  await pullPreferences();

  let resolve!: (value: unknown) => void;
  relay.mockReturnValueOnce(new Promise((done) => (resolve = done)));
  const pulling = pullPreferences();
  preferenceChanged("keybindings");
  resolve({ preferences: { keybindings: [{ key: "older" }] } });
  await pulling;
  expect(writeKeybindings).not.toHaveBeenCalled();

  relay.mockResolvedValue(undefined);
  await vi.advanceTimersByTimeAsync(600);
  expect(relay).toHaveBeenLastCalledWith(
    "PUT",
    "/v1/preferences",
    expect.objectContaining({
      preferences: expect.objectContaining({ keybindings: [{ key: "mine" }] }),
    }),
  );
  relay.mockResolvedValueOnce({ preferences: { keybindings: [{ key: "theirs" }] } });
  await pullPreferences();
  expect(writeKeybindings).toHaveBeenCalledWith([{ key: "theirs" }]);
});

it("pushes the usage choice only when this device's answer changes", async () => {
  const pushedUsage = () =>
    relay.mock.calls.filter(
      ([method, , body]) =>
        method === "PUT" && "usage" in (body as { preferences: object }).preferences,
    );
  forgetSyncedPreferences();
  settings.usageAnalytics = null;
  relay.mockResolvedValueOnce({ preferences: {} });
  await pullPreferences();
  relay.mockResolvedValue(undefined);
  await vi.advanceTimersByTimeAsync(600);
  // Never asked here: nothing sent, so nothing clears another device's answer.
  expect(pushedUsage()).toEqual([]);

  relay.mockResolvedValueOnce({ preferences: { usage: true } });
  await pullPreferences();
  expect(settings.usageAnalytics).toBe(true);

  // Another setting changed here while this copy is stale: the answer isn't sent with it.
  preferenceChanged("settings");
  preferenceChanged("usage");
  await vi.advanceTimersByTimeAsync(600);
  expect(pushedUsage()).toEqual([]);

  settings.usageAnalytics = false;
  preferenceChanged("usage");
  await vi.advanceTimersByTimeAsync(600);
  expect(pushedUsage()).toEqual([["PUT", "/v1/preferences", { preferences: { usage: false } }]]);
  delete settings.usageAnalytics;
});

it("never writes a pulled usage answer over one given here meanwhile", async () => {
  forgetSyncedPreferences();
  settings.usageAnalytics = true;
  relay.mockResolvedValueOnce({ preferences: { usage: true } });
  await pullPreferences();

  // The pull brings the older yes while this device turns usage off.
  duringRead = () => {
    settings.usageAnalytics = false;
    preferenceChanged("usage");
  };
  relay.mockResolvedValueOnce({ preferences: { usage: true } });
  await pullPreferences();
  expect(settings.usageAnalytics).toBe(false);

  relay.mockResolvedValue(undefined);
  await vi.advanceTimersByTimeAsync(600);
  expect(relay).toHaveBeenLastCalledWith("PUT", "/v1/preferences", {
    preferences: expect.objectContaining({ usage: false }),
  });
  delete settings.usageAnalytics;
});
