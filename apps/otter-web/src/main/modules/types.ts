import type { ModuleManifest } from "@otter/contracts/modules";
import type { ComponentType } from "react";

import type { Workspace } from "../extensions/workspaces";
import type { AppMode } from "../mail/spaces";

/** A module in the rail (Mail, Calendar, Drive, Browser, Agents, an extension's workspace). */
export type AppModule = {
  id: string;
  manifest: ModuleManifest;
  /** Its place in the rail: what the rail's saved order and `modeOf` name it. */
  mode: AppMode;
  /** The space it opens, at `/<id>/<home>`; Mail's are the mailboxes. */
  space?: string;
  /** Solid when selected, contoured when not. */
  Icon: ComponentType<{ selected?: boolean; className?: string }>;
  /** Whether this app has what it needs (`features`), beyond the manifest's `platforms`. */
  available?: () => boolean;
  /** Its page in Settings, at `/settings/<settingsPane>`. */
  settingsPane?: string;
  /** That page's settings, for a module the app has no pane of its own for (an extension's). */
  Settings?: ComponentType;
  /** An extension's workspace: its sidebar and main area. */
  workspace?: Workspace;
};
