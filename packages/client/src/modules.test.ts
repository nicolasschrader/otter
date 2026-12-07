import { beforeEach, expect, it, vi } from "vite-plus/test";
import { BUILTIN_MODULE_MANIFESTS, type ModuleManifest } from "@otter/contracts/modules";

const storage = new Map<string, string>();
const invoke = vi.fn(() => Promise.resolve());

async function load() {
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
  });
  return {
    ...(await import("./preferences.ts")),
    ...(await import("./flags.ts")),
    ...(await import("./modules.ts")),
  };
}

const drive = BUILTIN_MODULE_MANIFESTS.find((m) => m.id === "drive")!;
const mail = BUILTIN_MODULE_MANIFESTS.find((m) => m.id === "mail")!;

beforeEach(() => {
  storage.clear();
  invoke.mockClear();
  (globalThis as { desktopBridge?: unknown }).desktopBridge = { invoke, on: () => () => {} };
});

it("has every module on by default", async () => {
  const { getModuleOverrides, isModuleEnabled } = await load();
  expect(getModuleOverrides()).toEqual({});
  for (const m of BUILTIN_MODULE_MANIFESTS) expect(isModuleEnabled(m)).toBe(true);
});

it("turns a module off and back, synced in otter:modules", async () => {
  const { getModuleOverrides, isModuleEnabled, resetModuleEnabled, setModuleEnabled } =
    await load();
  setModuleEnabled("drive", false);
  expect(isModuleEnabled(drive)).toBe(false);
  expect(isModuleEnabled(mail)).toBe(true);
  expect(invoke).toHaveBeenCalledWith("preferences:setUi", {
    key: "otter:modules",
    value: '{"drive":false}',
  });
  const read = getModuleOverrides();
  expect(getModuleOverrides()).toBe(read);
  resetModuleEnabled("drive");
  expect(isModuleEnabled(drive)).toBe(true);
  expect(storage.get("otter:modules")).toBe("{}");
});

it("keeps Drive off for someone who turned its extension off, until they choose again", async () => {
  storage.set("otter:extensions:disabled", '["otter-drive"]');
  const { isModuleEnabled, resetModuleEnabled, setModuleEnabled } = await load();
  expect(isModuleEnabled(drive)).toBe(false);
  setModuleEnabled("mail", true);
  expect(JSON.parse(storage.get("otter:modules")!)).toEqual({
    "otter-drive": false,
    drive: false,
    mail: true,
  });
  resetModuleEnabled("drive");
  expect(isModuleEnabled(drive)).toBe(true);
});

it("gates a module on its lab and entitlement", async () => {
  const { isModuleEnabled, setAccountFlags, setLab, setModuleEnabled } = await load();
  const accounting: ModuleManifest = {
    id: "accounting",
    title: "Accounting",
    description: "",
    home: "home",
    defaultEnabled: false,
    lab: "sidebar:compact-rail",
    entitlement: "accounting",
  };
  setModuleEnabled("accounting", true);
  expect(isModuleEnabled(accounting)).toBe(false);
  setLab("sidebar:compact-rail", true);
  expect(isModuleEnabled(accounting)).toBe(false);
  setAccountFlags(undefined, ["accounting"]);
  expect(isModuleEnabled(accounting)).toBe(true);
});

it("hears another device turn a module off", async () => {
  const { isModuleEnabled, onSyncedPreferenceChange, syncedPreferenceChanged } = await load();
  const heard = vi.fn();
  onSyncedPreferenceChange(heard);
  storage.set("otter:modules", '{"mail":false}');
  syncedPreferenceChanged("otter:modules");
  expect(heard).toHaveBeenCalledWith("otter:modules");
  expect(isModuleEnabled(mail)).toBe(false);
});
