import { readJson, writeJson } from "../json-file.ts";

import { DEFAULT_SETTINGS, type AppSettings } from "@otter/contracts";
export {
  DEFAULT_SETTINGS,
  type AgentNotificationsMode,
  type AppSettings,
  type NotificationsMode,
} from "@otter/contracts";

export async function getSettings(): Promise<AppSettings> {
  return { ...DEFAULT_SETTINGS, ...(await readJson<Partial<AppSettings>>("settings.json")) };
}

type SettingsListener = (settings: AppSettings, patch: Partial<AppSettings>) => void;
const listeners = new Set<SettingsListener>();

export function onSettingsChanged(listener: SettingsListener): void {
  listeners.add(listener);
}

let writes: Promise<unknown> = Promise.resolve();

/** One at a time, so a change made meanwhile (turning usage off) is never written back over. */
export function updateSettings(patch: Partial<AppSettings>): Promise<AppSettings> {
  const update = writes.then(async () => {
    const updated = { ...(await getSettings()), ...patch };
    await writeJson("settings.json", updated);
    for (const listener of listeners) listener(updated, patch);
    return updated;
  });
  writes = update.catch(() => {});
  return update;
}
