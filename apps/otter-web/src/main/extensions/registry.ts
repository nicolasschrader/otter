import calendarInvites from "@otter/extension-calendar-invites/ui";
import claude from "@otter/extension-claude/ui";
import codex from "@otter/extension-codex/ui";
import hermes from "@otter/extension-hermes/ui";
import openclaw from "@otter/extension-openclaw/ui";
import otterDrive from "@otter/extension-otter-drive/ui";
import signInCodes from "@otter/extension-sign-in-codes/ui";
import todoist from "@otter/extension-todoist/ui";
import translation from "@otter/extension-translation/ui";
import varys from "@otter/extension-varys/ui";
import { useMemo, useSyncExternalStore } from "react";

import { runsOn, type AppPlatform, type ExtensionCategory } from "@otter/contracts/extensions";
import type { ModuleManifest } from "@otter/contracts/modules";

import { subscribeLabs } from "@otter/client/flags";
import { getModuleOverrides, isModuleEnabled, setModuleEnabled } from "@otter/client/modules";
import { onSyncedPreferenceChange } from "@otter/client/preferences";
import type { AgentContribution, UiExtension } from "./types";
import type { SettingsPane } from "../app-api";

export const EXTENSIONS: readonly UiExtension[] = [
  signInCodes,
  calendarInvites,
  translation,
  todoist,
  otterDrive,
  hermes,
  openclaw,
  varys,
  codex,
  claude,
];

export const CATEGORY_PANE: Record<ExtensionCategory, SettingsPane> = {
  agent: "agents",
  integration: "accounts",
  connection: "accounts",
  mail: "mail",
  drive: "drive",
};

export const APP_PLATFORM: AppPlatform =
  window.desktopBridge.platform === "web"
    ? "web"
    : window.desktopBridge.platform === "darwin"
      ? "mac"
      : "linux";

export function availableExtensions(): readonly UiExtension[] {
  return EXTENSIONS.filter((e) => runsOn(e.manifest, APP_PLATFORM) && (e.available?.() ?? true));
}

export function hasCategory(category: ExtensionCategory): boolean {
  return availableExtensions().some((e) => e.manifest.category === category);
}

/**
 * An extension that contributes a single workspace (e.g. `otter-drive` -> `"drive"`)
 * shares its enablement state under that workspace id so toggling the module cleanly
 * controls both the workspace and the extension without split state.
 */
export function extensionModuleId(id: string): string {
  const ext = EXTENSIONS.find((e) => e.manifest.id === id);
  const workspaces = ext?.manifest.contributes?.workspaces;
  if (workspaces && workspaces.length === 1) return workspaces[0]!.id;
  return id;
}

function extensionAsModule(ext: UiExtension): ModuleManifest {
  const { manifest } = ext;
  return {
    id: extensionModuleId(manifest.id),
    title: manifest.name,
    description: manifest.description,
    home: "",
    platforms: manifest.platforms,
    defaultEnabled: manifest.defaultEnabled,
    lab: manifest.lab,
    entitlement: manifest.entitlement,
  };
}

export function extensionEnabled(id: string): boolean {
  const ext = EXTENSIONS.find((e) => e.manifest.id === id);
  if (ext) return isModuleEnabled(extensionAsModule(ext));
  return getModuleOverrides()[extensionModuleId(id)] ?? true;
}

function subscribeExtensionState(listener: () => void): () => void {
  const offLabs = subscribeLabs(listener);
  const offPrefs = onSyncedPreferenceChange((key) => {
    if (key === "otter:modules" || key === "otter:extensions:disabled") listener();
  });
  return () => {
    offLabs();
    offPrefs();
  };
}

function readDisabledIds(): string {
  return EXTENSIONS.filter((e) => !isModuleEnabled(extensionAsModule(e)))
    .map((e) => e.manifest.id)
    .join("\n");
}

export function useDisabledExtensions(): ReadonlySet<string> {
  const key = useSyncExternalStore(subscribeExtensionState, readDisabledIds);
  return useMemo(() => new Set(key ? key.split("\n") : []), [key]);
}

export function setExtensionEnabled(id: string, enabled: boolean): void {
  setModuleEnabled(extensionModuleId(id), enabled);
}

export function useEnabledExtensions(): readonly UiExtension[] {
  const disabled = useDisabledExtensions();
  return useMemo(
    () => availableExtensions().filter((e) => !e.agent && !disabled.has(e.manifest.id)),
    [disabled],
  );
}

export function agentContribution(kind: string): AgentContribution | undefined {
  return EXTENSIONS.find((e) => e.manifest.id === kind)?.agent;
}
