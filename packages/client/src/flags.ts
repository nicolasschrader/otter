import { useMemo, useSyncExternalStore } from "react";
import {
  type AccountFlagOverrides,
  type FlagDefinition,
  type FlagScope,
  isVisibleOnTrack,
  LAB_FLAGS,
  LAB_FLAGS_BY_ID,
  type LabFlag,
  type LabFlagId,
  type LabFlagValue,
  parseLabValue,
  type ReleaseTrack,
  resolveLabValue,
} from "@otter/contracts/flags";

import { host } from "./host.ts";
import {
  getSyncedPreference,
  onSyncedPreferenceChange,
  setSyncedPreference,
} from "./preferences.ts";

const SYNCED_KEY = "otter:labs";
const LOCAL_KEY = "otter:labs:local";
const PREVIEW_ALL = "labs:show-all-channels" satisfies LabFlagId;

type Choices = Readonly<Partial<Record<string, unknown>>>;

const listeners = new Set<() => void>();
let accountFlags: AccountFlagOverrides = {};
let entitlements: ReadonlySet<string> = new Set();

function notify(): void {
  for (const listener of listeners) listener();
}

/** Hears any change to what a lab resolves to: the user's choices, here or synced, or the account's. */
export function subscribeLabs(listener: () => void): () => void {
  listeners.add(listener);
  const off = onSyncedPreferenceChange((key) => {
    if (key === SYNCED_KEY) listener();
  });
  return () => {
    listeners.delete(listener);
    off();
  };
}

const lastRead: Partial<Record<FlagScope, { raw: string; choices: Choices }>> = {};

function readChoices(scope: FlagScope): Choices {
  const raw =
    (scope === "synced" ? getSyncedPreference(SYNCED_KEY) : host().storage.get(LOCAL_KEY)) ?? "";
  const last = lastRead[scope];
  if (last?.raw === raw) return last.choices;
  const choices = parseChoices(raw);
  lastRead[scope] = { raw, choices };
  return choices;
}

function parseChoices(raw: string): Choices {
  if (!raw) return {};
  try {
    const value: unknown = JSON.parse(raw);
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Choices)
      : {};
  } catch {
    return {};
  }
}

function writeChoices(scope: FlagScope, choices: Choices): void {
  const raw = JSON.stringify(choices);
  if (scope === "synced") {
    setSyncedPreference(SYNCED_KEY, raw);
    return;
  }
  host().storage.set(LOCAL_KEY, raw);
  notify();
}

export function getReleaseTrack(): ReleaseTrack {
  return host().releaseTrack?.() ?? "stable";
}

function previewAllChannels(): boolean {
  return getLab(PREVIEW_ALL) === true;
}

export function getLab<Id extends LabFlagId>(id: Id): LabFlagValue<Id> {
  const def: FlagDefinition = LAB_FLAGS_BY_ID[id];
  return resolveLabValue(def, {
    userValue: readChoices(def.scope)[id],
    accountOverrides: accountFlags,
    track: getReleaseTrack(),
    previewAllChannels: id !== PREVIEW_ALL && previewAllChannels(),
  }) as LabFlagValue<Id>;
}

export function useLab<Id extends LabFlagId>(id: Id): LabFlagValue<Id> {
  return useSyncExternalStore(subscribeLabs, () => getLab(id));
}

export function setLab<Id extends LabFlagId>(id: Id, value: LabFlagValue<Id>): void {
  const def: FlagDefinition = LAB_FLAGS_BY_ID[id];
  if (parseLabValue(def, value) === undefined) return;
  writeChoices(def.scope, { ...readChoices(def.scope), [id]: value });
}

/** Back to the flag's default: forgets the user's choice. */
export function resetLab(id: LabFlagId): void {
  const { scope } = LAB_FLAGS_BY_ID[id];
  const { [id]: _, ...rest } = readChoices(scope);
  writeChoices(scope, rest);
}

/** Whether the user chose a value of their own for the flag. */
export function isLabOverridden(id: LabFlagId): boolean {
  const def: FlagDefinition = LAB_FLAGS_BY_ID[id];
  return parseLabValue(def, readChoices(def.scope)[id]) !== undefined;
}

export function useLabOverridden(id: LabFlagId): boolean {
  return useSyncExternalStore(subscribeLabs, () => isLabOverridden(id));
}

/** Whether Settings → Labs shows the flag on this build. */
export function isLabVisible(def: FlagDefinition): boolean {
  return isVisibleOnTrack(def.visibility, getReleaseTrack()) || previewAllChannels();
}

export function useVisibleLabs(): readonly LabFlag[] {
  const ids = useSyncExternalStore(subscribeLabs, () =>
    LAB_FLAGS.filter(isLabVisible)
      .map((def) => def.id)
      .join("\n"),
  );
  return useMemo(() => {
    const visible = new Set(ids.split("\n"));
    return LAB_FLAGS.filter((def) => visible.has(def.id));
  }, [ids]);
}

/** What the Otter account sets (the relay's `/v1/me`): flags over the user's choices, and entitlements. */
export function setAccountFlags(
  flags: AccountFlagOverrides | undefined,
  next: readonly string[] | undefined,
): void {
  const nextFlags = flags ?? {};
  const nextEntitlements = new Set(next ?? []);
  if (
    sameRecord(accountFlags, nextFlags) &&
    nextEntitlements.size === entitlements.size &&
    [...nextEntitlements].every((e) => entitlements.has(e))
  )
    return;
  accountFlags = { ...nextFlags };
  entitlements = nextEntitlements;
  notify();
}

export function getAccountEntitlements(): ReadonlySet<string> {
  return entitlements;
}

export function useAccountEntitlements(): ReadonlySet<string> {
  return useSyncExternalStore(subscribeLabs, getAccountEntitlements);
}

function sameRecord(a: AccountFlagOverrides, b: AccountFlagOverrides): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => a[k] === b[k]);
}
