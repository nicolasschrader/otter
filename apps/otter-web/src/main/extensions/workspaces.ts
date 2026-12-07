/**
 * Extensions' workspaces (types.ts `WorkspaceContribution`): what the
 * manifests declare, joined with what the `./ui` halves draw. A workspace's
 * space is `__<id>__`, so its address is `/<id>/<location>/<item>`.
 */

import { useNavigate } from "@tanstack/react-router";
import { getAccountEntitlements, getLab } from "@otter/client/flags";
import { placeHref, workspaceSpace } from "@otter/client/places";
import type { LabFlagId } from "@otter/contracts/flags";
import { BUILTIN_MODULE_MANIFESTS, type ModuleManifest } from "@otter/contracts/modules";
import { useCallback, useMemo } from "react";

import { features } from "../features";
import {
  APP_PLATFORM,
  availableExtensions,
  extensionEnabled,
  hasCategory,
  useDisabledExtensions,
} from "./registry";
import type { WorkspaceContribution, WorkspaceLocation } from "./types";

export type Workspace = WorkspaceContribution & {
  title: string;
  extensionId: string;
  description: string;
  defaultEnabled?: boolean;
  lab?: LabFlagId;
  entitlement?: string;
};

const SPACE = /^__([a-z]+)__$/;

let all: readonly Workspace[] | null = null;

export function allWorkspaces(): readonly Workspace[] {
  all ??= availableExtensions().flatMap((e) =>
    (e.manifest.contributes?.workspaces ?? []).map((declared) => {
      const drawn = e.workspaces?.find((w) => w.id === declared.id);
      if (!drawn)
        throw new Error(`${e.manifest.id} declares the workspace ${declared.id} but draws none.`);
      return {
        ...drawn,
        title: declared.title,
        extensionId: e.manifest.id,
        description: e.manifest.description,
        defaultEnabled: e.manifest.defaultEnabled,
        lab: e.manifest.lab,
        entitlement: e.manifest.entitlement,
      };
    }),
  );
  return all;
}

export function workspaceAsModule(workspace: Workspace): ModuleManifest {
  return {
    id: workspace.id,
    title: workspace.title,
    description: workspace.description,
    home: workspace.home,
    defaultEnabled: workspace.defaultEnabled,
    lab: workspace.lab,
    entitlement: workspace.entitlement,
  };
}

const BUILTIN_MODULE_IDS = new Set<string>(BUILTIN_MODULE_MANIFESTS.map((m) => m.id));

function isModuleUnlocked(manifest: Pick<ModuleManifest, "lab" | "entitlement">): boolean {
  if (manifest.entitlement !== undefined && !getAccountEntitlements().has(manifest.entitlement))
    return false;
  if (manifest.lab !== undefined && getLab(manifest.lab) !== true) return false;
  return true;
}

/** All modules available on this platform and unlocked for the current account and labs. */
export function availableModules(): readonly ModuleManifest[] {
  const builtinManifests: readonly ModuleManifest[] = BUILTIN_MODULE_MANIFESTS;
  const builtins = builtinManifests.filter((m) => {
    if (m.platforms && !m.platforms.includes(APP_PLATFORM)) return false;
    if (m.id === "browser" && !features.browser) return false;
    if (m.id === "drive" && !hasCategory("drive")) return false;
    return isModuleUnlocked(m);
  });
  const extras: ModuleManifest[] = allWorkspaces()
    .filter((w) => !BUILTIN_MODULE_IDS.has(w.id))
    .map(workspaceAsModule)
    .filter(isModuleUnlocked);
  return [...builtins, ...extras];
}

export function workspaceOf(spaceId: string | null): Workspace | undefined {
  const id = spaceId ? SPACE.exec(spaceId)?.[1] : undefined;
  const workspace = id ? allWorkspaces().find((w) => w.id === id) : undefined;
  return workspace && extensionEnabled(workspace.extensionId) ? workspace : undefined;
}

export const isWorkspaceSegment = (segment: string) =>
  allWorkspaces().some((w) => w.id === segment);

export function useWorkspaces(): readonly Workspace[] {
  const disabled = useDisabledExtensions();
  return useMemo(() => allWorkspaces().filter((w) => !disabled.has(w.extensionId)), [disabled]);
}

export function useOpenWorkspace(): (
  id: string,
  to?: Partial<WorkspaceLocation>,
  replace?: boolean,
) => void {
  const navigate = useNavigate();
  return useCallback(
    (id, to = {}, replace = false) => {
      const workspace = allWorkspaces().find((w) => w.id === id);
      if (!workspace) return;
      const href = placeHref(workspaceSpace(id), to.location ?? workspace.home, to.item);
      void navigate({ href, replace });
    },
    [navigate],
  );
}
