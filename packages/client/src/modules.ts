import { useSyncExternalStore } from "react";
import {
  type ModuleEnableOverrides,
  type ModuleManifest,
  parseModuleOverrides,
  resolveModuleEnabled,
} from "@otter/contracts/modules";

import { getAccountEntitlements, getLab, getReleaseTrack, subscribeLabs } from "./flags.ts";
import {
  getSyncedPreference,
  onSyncedPreferenceChange,
  type SyncedKey,
  setSyncedPreference,
} from "./preferences.ts";

const KEY = "otter:modules";
const LEGACY_KEY = "otter:extensions:disabled";
const KEYS: ReadonlySet<SyncedKey> = new Set([KEY, LEGACY_KEY]);

function subscribe(listener: () => void): () => void {
  const offLabs = subscribeLabs(listener);
  const offModules = onSyncedPreferenceChange((key) => {
    if (KEYS.has(key)) listener();
  });
  return () => {
    offLabs();
    offModules();
  };
}

let lastRead: {
  raw: string | null;
  legacy: string | null;
  overrides: ModuleEnableOverrides;
} | null = null;

/** Each module the user turned on or off; until they first do, what they turned off as extensions. */
export function getModuleOverrides(): ModuleEnableOverrides {
  const raw = getSyncedPreference(KEY);
  const legacy = getSyncedPreference(LEGACY_KEY);
  if (lastRead?.raw !== raw || lastRead.legacy !== legacy)
    lastRead = { raw, legacy, overrides: parseModuleOverrides(raw, legacy) };
  return lastRead.overrides;
}

export function useModuleOverrides(): ModuleEnableOverrides {
  return useSyncExternalStore(subscribe, getModuleOverrides);
}

export function isModuleEnabled(manifest: ModuleManifest): boolean {
  return resolveModuleEnabled(manifest, {
    overrides: getModuleOverrides(),
    labs: (id) => getLab(id) === true,
    entitlements: getAccountEntitlements(),
    track: getReleaseTrack(),
  });
}

export function useModuleEnabled(manifest: ModuleManifest): boolean {
  return useSyncExternalStore(subscribe, () => isModuleEnabled(manifest));
}

export function setModuleEnabled(id: string, enabled: boolean): void {
  write({ ...getModuleOverrides(), [id]: enabled });
}

/** Back to the module's default. */
export function resetModuleEnabled(id: string): void {
  const { [id]: _, ...rest } = getModuleOverrides();
  write(rest);
}

function write(overrides: ModuleEnableOverrides): void {
  setSyncedPreference(KEY, JSON.stringify(overrides));
}
