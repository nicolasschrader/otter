/**
 * Extensions' workspaces (types.ts `WorkspaceContribution`): what the
 * manifests declare, joined with what the `./ui` halves draw. A workspace's
 * space is `__<id>__`, so its address is `/<id>/<location>/<item>`.
 */

import { useNavigate } from "@tanstack/react-router";
import { placeHref, workspaceSpace } from "@otter/client/places";
import type { LabFlagId } from "@otter/contracts/flags";
import type { ModuleManifest } from "@otter/contracts/modules";
import { useCallback } from "react";

import { availableExtensions, extensionEnabled } from "./registry";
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

export function workspaceOf(spaceId: string | null): Workspace | undefined {
  const id = spaceId ? SPACE.exec(spaceId)?.[1] : undefined;
  const workspace = id ? allWorkspaces().find((w) => w.id === id) : undefined;
  return workspace && extensionEnabled(workspace.extensionId) ? workspace : undefined;
}

export const isWorkspaceSegment = (segment: string) =>
  allWorkspaces().some((w) => w.id === segment);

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
