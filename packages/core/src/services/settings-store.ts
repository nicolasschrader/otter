import { readJson, writeJson } from "../json-file.ts";
import { platform, type Platform } from "../platform.ts";

import { DEFAULT_SETTINGS, type AppSettings } from "@otter/contracts";
export {
  DEFAULT_SETTINGS,
  type AgentNotificationsMode,
  type AppSettings,
  type NotificationsMode,
} from "@otter/contracts";

const settingsCache = new WeakMap<Platform, AppSettings>();

export async function getSettings(): Promise<AppSettings> {
  const p = platform();
  const cached = settingsCache.get(p);
  if (cached) return cached;
  const loaded = {
    ...DEFAULT_SETTINGS,
    ...(await readJson<Partial<AppSettings>>("settings.json")),
  };
  settingsCache.set(p, loaded);
  return loaded;
}

type SettingsListener = (settings: AppSettings, patch: Partial<AppSettings>) => void;
const listeners = new Set<SettingsListener>();

export function onSettingsChanged(listener: SettingsListener): void {
  listeners.add(listener);
}

let writes: Promise<unknown> = Promise.resolve();

/**
 * One at a time, so a change made meanwhile (turning usage off) is never written back over. A
 * function decides its patch when its turn comes.
 */
export function updateSettings(
  change: Partial<AppSettings> | ((settings: AppSettings) => Partial<AppSettings>),
): Promise<AppSettings> {
  const update = writes.then(async () => {
    const settings = await getSettings();
    const patch = typeof change === "function" ? change(settings) : change;
    const updated = { ...settings, ...patch };
    settingsCache.set(platform(), updated);
    await writeJson("settings.json", updated);
    for (const listener of listeners) listener(updated, patch);
    return updated;
  });
  writes = update.catch(() => {});
  return update;
}
