import { beforeEach, expect, it, vi } from "vite-plus/test";

const files = new Map<string, unknown>();
/** A new one each test: the UI preferences are cached by platform. */
let state = { relaySession: "cookie" };
/** The account's store, as the copy here has it once synced. */
const store = new Map<string, unknown>();
const sync = vi.fn(async () => {});
const mutate = vi.fn(async (_mutations: unknown) => {});
vi.mock("../json-file.ts", () => ({
  readJson: async (name: string) => files.get(name),
  writeJson: async (name: string, value: unknown) => void files.set(name, value),
}));
vi.mock("../platform.ts", () => ({ platform: () => state }));
vi.mock("../logger.ts", () => ({ logger: { info: vi.fn(), warn: vi.fn(), failure: vi.fn() } }));
vi.mock("../ipc.ts", () => ({ broadcast: vi.fn() }));
vi.mock("../modules.ts", () => ({ runs: () => false, followUiPreferences: () => {} }));
vi.mock("./otter-account.ts", () => ({ getOtterUser: () => ({ id: "test-user" }) }));
vi.mock("./agent-sync.ts", () => ({
  syncAgentData: () => sync(),
  mutate: (mutations: unknown) => mutate(mutations),
  onArrived: () => {},
  entry: (key: string) => store.get(key),
  entries: (prefix: string) =>
    [...store].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => ({ key, value })),
}));
vi.mock("./keybindings-store.ts", () => ({
  readKeybindings: async () => ({ rules: null }),
  writeKeybindings: vi.fn(),
}));
vi.mock("./mail-sync.ts", () => ({
  configureAutoSync: vi.fn(),
  followMailboxArrangement: vi.fn(),
}));
vi.mock("./settings-store.ts", () => ({
  getSettings: async () => ({ usageAnalytics: null }),
  updateSettings: vi.fn(),
}));

beforeEach(() => {
  files.clear();
  store.clear();
  sync.mockReset();
  mutate.mockClear();
  state = { relaySession: "cookie" };
});
const { getUiPreferences, setUiPreference } = await import("./preferences.ts");

it("waits for a new browser's account appearance before returning it", async () => {
  let synced!: () => void;
  sync.mockReturnValue(new Promise<void>((done) => (synced = done)));
  let ready = false;
  const loading = getUiPreferences(true).then((ui) => {
    ready = true;
    return ui;
  });
  await Promise.resolve();
  expect(ready).toBe(false);
  store.set("pref/otter:theme-source", "dark");
  store.set("pref/otter:theme:dark", "grove");
  synced();
  expect(await loading).toEqual({ "otter:theme-source": "dark", "otter:theme:dark": "grove" });
});

it("uses cached appearance without waiting for the network", async () => {
  files.set("ui-preferences.json", { "otter:theme:dark": "ocean" });
  expect(await getUiPreferences(true)).toEqual({ "otter:theme:dark": "ocean" });
  expect(sync).not.toHaveBeenCalled();
});

it("sends only what changed, one preference at a time", async () => {
  files.set("ui-preferences.json", { "otter:theme:dark": "ocean" });
  store.set("pref/otter:theme:dark", "ocean");
  await setUiPreference("otter:contrast", "more");
  expect(mutate).toHaveBeenLastCalledWith([
    { op: "pref.set", name: "otter:contrast", value: "more" },
  ]);
});
