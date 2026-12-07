import type { ExtensionManifest } from "@otter/contracts/extensions";
import {
  type FlagDefinition,
  LAB_FLAGS_BY_ID,
  type LabFlagId,
  type LabFlagValue,
  type ReleaseTrack,
  resolveLabValue,
} from "@otter/contracts/flags";
import {
  BUILTIN_MODULE_MANIFESTS,
  type ModuleManifest,
  parseModuleOverrides,
  resolveModuleEnabled,
} from "@otter/contracts/modules";

import { platform, type Platform } from "./platform.ts";
import { getOtterAccountFlags } from "./services/otter-account.ts";

/** The modules core starts beside what is always on (the Otter account, agents and chats, preferences). */
export type CoreModule = "mail" | "calendar";

export const ALL_MODULES: readonly CoreModule[] = ["mail", "calendar"];

let started: ReadonlySet<CoreModule> = new Set(ALL_MODULES);

export function setModules(modules: readonly CoreModule[]): void {
  // Calendars are the mailboxes' own: their sign-ins, sync and switches are mail's.
  if (modules.includes("calendar") && !modules.includes("mail"))
    throw new Error("The calendar module needs the mail module.");
  started = new Set(modules);
}

export const runs = (module: CoreModule): boolean => started.has(module);

const uiSnapshots = new WeakMap<Platform, Readonly<Record<string, string>>>();

function currentPlatform(): Platform | null {
  try {
    return platform();
  } catch {
    return null;
  }
}

/** What the UI preferences say now, for the synchronous checks below (preferences.ts keeps it). */
export function followUiPreferences(ui: Readonly<Record<string, string>>): void {
  const p = currentPlatform();
  if (p) uiSnapshots.set(p, ui);
}

const ui = (): Readonly<Record<string, string>> => {
  const p = currentPlatform();
  return (p && uiSnapshots.get(p)) ?? {};
};

const releaseTrack = (): ReleaseTrack => currentPlatform()?.releaseTrack ?? "stable";

function labChoices(): Readonly<Record<string, unknown>> {
  const raw = ui()["otter:labs"];
  if (!raw) return {};
  try {
    const value: unknown = JSON.parse(raw);
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/** A lab's value: the account's override, else the user's synced choice, else its default. */
export function getCoreLabValue<Id extends LabFlagId>(id: Id): LabFlagValue<Id> {
  const def: FlagDefinition = LAB_FLAGS_BY_ID[id];
  return resolveLabValue(def, {
    userValue: def.scope === "synced" ? labChoices()[id] : undefined,
    accountOverrides: getOtterAccountFlags().flags,
    track: releaseTrack(),
  }) as LabFlagValue<Id>;
}

/**
 * Whether the user has an extension on. One that brings a single workspace is that module (Otter
 * Drive is `drive`), as the app's Settings has it; its lab and entitlement are its manifest's.
 */
export function isUserExtensionEnabled(manifest: ExtensionManifest): boolean {
  const workspaces = manifest.contributes?.workspaces;
  const id = workspaces?.length === 1 ? workspaces[0]!.id : manifest.id;
  return isUserModuleEnabled(id, {
    id,
    title: manifest.name,
    description: manifest.description,
    home: "",
    platforms: manifest.platforms,
    defaultEnabled: manifest.defaultEnabled,
    lab: manifest.lab,
    entitlement: manifest.entitlement,
  });
}

/** Whether the user has a module on (Settings → Modules), with its lab and the account's entitlements. */
export function isUserModuleEnabled(id: string, manifest?: ModuleManifest): boolean {
  const prefs = ui();
  const overrides = parseModuleOverrides(
    prefs["otter:modules"],
    prefs["otter:extensions:disabled"],
  );
  const found =
    manifest ?? (BUILTIN_MODULE_MANIFESTS as readonly ModuleManifest[]).find((m) => m.id === id);
  if (!found) return overrides[id] ?? true;
  return resolveModuleEnabled(found, {
    overrides,
    labs: (lab) => getCoreLabValue(lab) === true,
    entitlements: getOtterAccountFlags().entitlements,
    track: releaseTrack(),
  });
}
