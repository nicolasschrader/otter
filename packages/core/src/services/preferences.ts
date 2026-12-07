// Each preference is one entry of the account's store (agent-sync.ts): set here, it's a mutation;
// from another device, it's written over this device's own files once the copy has caught up.

import { prefKey } from "@otter/contracts/agent-sync";

import { broadcast } from "../ipc.ts";
import { readJson, writeJson } from "../json-file.ts";
import { logger } from "../logger.ts";
import { followUiPreferences, runs } from "../modules.ts";
import { platform, type Platform } from "../platform.ts";
import { entries, entry, mutate, onArrived, syncAgentData } from "./agent-sync.ts";
import { readKeybindings, writeKeybindings } from "./keybindings-store.ts";
import { configureAutoSync, followMailboxArrangement } from "./mail-sync.ts";
import { getOtterUser } from "./otter-account.ts";
import { followAliasMailApart } from "./alias-mailboxes.ts";
import { getSettings, updateSettings, type AppSettings } from "./settings-store.ts";

const UI_FILE = "ui-preferences.json";
export type UiPreferences = Record<string, string>;

const uiCache = new WeakMap<Platform, UiPreferences>();

export async function getUiPreferences(initialize = false): Promise<UiPreferences> {
  const p = platform();
  let cached = uiCache.get(p);
  if (!cached) {
    cached = (await readJson<UiPreferences>(UI_FILE)) ?? {};
    uiCache.set(p, cached);
    followUiPreferences(cached);
  }
  // A new browser has no palette yet. Sync before its first render instead of
  // waiting for the event stream; returning browsers keep the local fast path.
  if (
    initialize &&
    p.relaySession === "cookie" &&
    getOtterUser() &&
    Object.keys(cached).length === 0
  ) {
    await syncAgentData();
    await followPreferences();
    return uiCache.get(p) ?? cached;
  }
  return cached;
}

const uiListeners = new Set<(ui: UiPreferences) => void>();

/** Hears the UI preferences change: chosen on this device or arriving from another. */
export function onUiPreferencesChanged(listener: (ui: UiPreferences) => void): () => void {
  uiListeners.add(listener);
  return () => uiListeners.delete(listener);
}

async function writeUiPreferences(ui: UiPreferences): Promise<void> {
  uiCache.set(platform(), ui);
  followUiPreferences(ui);
  await writeJson(UI_FILE, ui);
  for (const listener of uiListeners) listener(ui);
  if (runs("mail")) {
    followMailboxArrangement(ui["mail:mailboxes"]);
    followAliasMailApart(ui["mail:alias-mail-apart"]);
  }
  broadcast("preferences:uiChanged", ui);
}

/** Sets the preferences in the account's store, those that changed. */
function share(values: Record<string, unknown>): Promise<void> {
  const changed = Object.entries(values).filter(
    ([name, value]) => JSON.stringify(entry(prefKey(name))) !== JSON.stringify(value),
  );
  return mutate(changed.map(([name, value]) => ({ op: "pref.set", name, value })));
}

let uiWrites: Promise<void> = Promise.resolve();

/** One at a time, so two choices made together don't lose one another. */
export function setUiPreference(key: string, value: string): Promise<void> {
  const write = uiWrites.then(async () => {
    const ui = await getUiPreferences();
    if (ui[key] === value) return;
    await writeUiPreferences({ ...ui, [key]: value });
    await share({ [key]: value });
  });
  uiWrites = write.catch(() => {});
  return write;
}

const SYNCED_SETTINGS = [
  "syncIntervalSeconds",
  "notificationsMode",
  "agentNotificationsMode",
  "calendarReminders",
  "readLanguages",
  "autoTranslate",
  // null until this device asks: it never sends that, nor clears another device's answer.
  "usageAnalytics",
] as const satisfies readonly (keyof AppSettings)[];

type SyncedSetting = (typeof SYNCED_SETTINGS)[number];

const SETTING = "settings:";
const KEYBINDINGS = "keybindings";

const isSyncedSetting = (key: string): key is SyncedSetting =>
  (SYNCED_SETTINGS as readonly string[]).includes(key);

/** Patches that wrote what the account has here: not this device's choices to send. */
const followedPatches = new WeakSet<Partial<AppSettings>>();

export function settingsChanged(patch: Partial<AppSettings>): Promise<void> {
  if (followedPatches.has(patch)) return Promise.resolve();
  return share(
    Object.fromEntries(
      Object.entries(patch)
        .filter(([key, value]) => isSyncedSetting(key) && value != null)
        .map(([key, value]) => [SETTING + key, value]),
    ),
  );
}

export async function keybindingsChanged(): Promise<void> {
  const { rules } = await readKeybindings();
  if (rules) await share({ [KEYBINDINGS]: rules });
}

/** What this device has, by preference name. */
async function local(): Promise<Map<string, unknown>> {
  const settings = await getSettings();
  const { rules } = await readKeybindings();
  const values = new Map<string, unknown>(Object.entries(await getUiPreferences()));
  for (const key of SYNCED_SETTINGS)
    if (settings[key] != null) values.set(SETTING + key, settings[key]);
  if (rules) values.set(KEYBINDINGS, rules);
  return values;
}

let following: Promise<void> = Promise.resolve();

/**
 * Writes what the account has over this device's files, and gives the account what only this
 * device has (its first sync).
 */
export function followPreferences(): Promise<void> {
  following = following
    .then(async () => {
      if (!getOtterUser()) return;
      const here = await local();
      const there = new Map(
        entries<unknown>("pref/").map(({ key, value }) => [key.slice("pref/".length), value]),
      );
      const missing = Object.fromEntries([...here].filter(([name]) => !there.has(name)));
      const ui: UiPreferences = {};
      const settings: Partial<Record<SyncedSetting, unknown>> = {};
      let keybindings: unknown;
      for (const [name, value] of there) {
        if (JSON.stringify(here.get(name)) === JSON.stringify(value)) continue;
        if (name === KEYBINDINGS) keybindings = value;
        else if (name.startsWith(SETTING)) {
          const key = name.slice(SETTING.length);
          if (isSyncedSetting(key)) settings[key] = value;
        } else if (typeof value === "string") ui[name] = value;
      }
      // Each written in its turn, and only if the account still has it: a choice made here
      // meanwhile is newer.
      const still = (name: string, value: unknown) =>
        JSON.stringify(entry(prefKey(name))) === JSON.stringify(value);
      if (Object.keys(ui).length > 0) {
        const write = uiWrites.then(async () => {
          const current = Object.entries(ui).filter(([name, value]) => still(name, value));
          if (current.length > 0)
            await writeUiPreferences({
              ...(await getUiPreferences()),
              ...Object.fromEntries(current),
            });
        });
        uiWrites = write.catch(() => {});
        await write;
      }
      if (Object.keys(settings).length > 0) {
        const updated = await updateSettings(() => {
          const patch: Partial<AppSettings> = Object.fromEntries(
            Object.entries(settings).filter(([key, value]) => still(SETTING + key, value)),
          );
          followedPatches.add(patch);
          return patch;
        });
        if (runs("mail")) configureAutoSync(updated.syncIntervalSeconds);
        broadcast("translation:settingsChanged");
      }
      if (keybindings !== undefined && still(KEYBINDINGS, keybindings)) {
        await writeKeybindings(keybindings);
        broadcast("keybindings:updated");
      }
      // Only what the account still lacks, here and at the relay: a choice made meanwhile wins.
      await mutate(
        Object.entries(missing)
          .filter(([name]) => entry(prefKey(name)) === undefined)
          .map(([name, value]) => ({ op: "pref.set", name, value, missing: true })),
      );
    })
    .catch((err: unknown) =>
      logger.failure("preferences", "Couldn't follow the account's preferences", err),
    );
  return following;
}

onArrived("pref", () => void followPreferences());
