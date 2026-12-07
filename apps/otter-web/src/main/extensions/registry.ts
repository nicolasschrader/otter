import calendarInvites from "@otter/extension-calendar-invites/ui";
import claude from "@otter/extension-claude/ui";
import codex from "@otter/extension-codex/ui";
import hermes from "@otter/extension-hermes/ui";
import openclaw from "@otter/extension-openclaw/ui";
import otterAccounting from "@otter/extension-otter-accounting/ui";
import otterDrive from "@otter/extension-otter-drive/ui";
import signInCodes from "@otter/extension-sign-in-codes/ui";
import todoist from "@otter/extension-todoist/ui";
import translation from "@otter/extension-translation/ui";
import varys from "@otter/extension-varys/ui";
import { useMemo, useSyncExternalStore } from "react";

import {
  runsOn,
  type AppPlatform,
  type ExtensionCategory,
  type ExtensionManifest,
} from "@otter/contracts/extensions";

import { setSyncedPreference } from "@otter/client/preferences";
import type { AgentContribution, UiExtension } from "./types";
import type { SettingsPane } from "../app-api";

export const EXTENSIONS: readonly UiExtension[] = [
  signInCodes,
  calendarInvites,
  translation,
  todoist,
  otterDrive,
  otterAccounting,
  hermes,
  openclaw,
  varys,
  codex,
  claude,
];

const CATEGORY_PANE: Record<Exclude<ExtensionCategory, "module">, SettingsPane> = {
  agent: "agents",
  integration: "integrations",
  connection: "accounts",
  mail: "mail",
};

/** A module's page in Settings is its own, named by its workspace's id (`drive`). */
const moduleOf = (manifest: ExtensionManifest) => manifest.contributes!.workspaces![0]!;

/** The page of Settings an extension is on. */
export const settingsPaneOf = (manifest: ExtensionManifest): SettingsPane =>
  manifest.category === "module" ? moduleOf(manifest).id : CATEGORY_PANE[manifest.category];

const APP_PLATFORM: AppPlatform =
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

export type ModulePane = { id: string; title: string; extension: UiExtension };

/** The modules extensions bring (Drive, Accounting), each a page of Settings. */
export function modulePanes(): readonly ModulePane[] {
  return availableExtensions()
    .filter((e) => e.manifest.category === "module")
    .map((extension) => ({ ...moduleOf(extension.manifest), extension }));
}

const DISABLED_KEY = "otter:extensions:disabled";
const CHANGE_EVENT = "otter:extensions-changed";

export function extensionEnabled(id: string): boolean {
  return !parseDisabled(readDisabled()).has(id);
}

function readDisabled(): string {
  return localStorage.getItem(DISABLED_KEY) ?? "[]";
}

function parseDisabled(raw: string): ReadonlySet<string> {
  try {
    const list: unknown = JSON.parse(raw);
    return new Set(Array.isArray(list) ? list.filter((id) => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

function subscribe(onChange: () => void): () => void {
  const onStorage = (e: StorageEvent) => e.key === DISABLED_KEY && onChange();
  window.addEventListener(CHANGE_EVENT, onChange);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(CHANGE_EVENT, onChange);
    window.removeEventListener("storage", onStorage);
  };
}

export function useDisabledExtensions(): ReadonlySet<string> {
  // The raw string is the snapshot, so the set is only rebuilt when it changes.
  const raw = useSyncExternalStore(subscribe, readDisabled);
  return useMemo(() => parseDisabled(raw), [raw]);
}

export function setExtensionEnabled(id: string, enabled: boolean): void {
  const disabled = new Set(parseDisabled(readDisabled()));
  if (enabled) disabled.delete(id);
  else disabled.add(id);
  setSyncedPreference(DISABLED_KEY, JSON.stringify([...disabled].sort()));
  window.dispatchEvent(new Event(CHANGE_EVENT));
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
