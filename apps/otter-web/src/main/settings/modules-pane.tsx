import { useNavigate } from "@tanstack/react-router";
import { useAccountEntitlements, useVisibleLabs } from "@otter/client/flags";
import { isModuleEnabled, setModuleEnabled, useModuleOverrides } from "@otter/client/modules";
import type { ModuleManifest } from "@otter/contracts/modules";
import { Badge } from "@otter/ui/components/badge";
import { IconButton } from "@otter/ui/components/button";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "@otter/ui/components/settings";
import { Switch } from "@otter/ui/components/switch";
import { toast } from "@otter/ui/components/toast";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { ChevronRightIcon, GlobeIcon } from "lucide-react";

import { AgentIcon } from "../agent/agent-icon";
import type { SettingsPane } from "../app-api";
import { WorkspaceIcon } from "../extensions/workspace-icon";
import { availableModules } from "../extensions/workspaces";
import { CalendarOutlineIcon, MailOutlineIcon } from "../mail/app-icons";
import { moduleSearchAnchorId, searchableSetting } from "./settings-search";

const MODULE_SETTINGS_PANES: Readonly<Record<string, SettingsPane>> = {
  mail: "mail",
  calendar: "calendar",
  drive: "drive",
  browser: "browser",
  agents: "agents",
};

function ModuleGlyph({ id, className }: { id: string; className?: string }) {
  if (id === "mail") return <MailOutlineIcon className={className} />;
  if (id === "calendar") return <CalendarOutlineIcon className={className} />;
  if (id === "browser") return <GlobeIcon className={className} />;
  if (id === "agents") return <AgentIcon className={className} />;
  return <WorkspaceIcon id={id} className={className} />;
}

export function ModulesPane() {
  // Subscribe to overrides, labs and entitlements so changes re-render immediately.
  useModuleOverrides();
  useVisibleLabs();
  useAccountEntitlements();

  const modules = availableModules();
  const enabledCount = modules.filter((mod) => isModuleEnabled(mod)).length;
  const coreModules = modules.filter((mod) => mod.defaultEnabled !== false);
  const optionalModules = modules.filter((mod) => mod.defaultEnabled === false);

  const handleToggle = (id: string, on: boolean) => {
    if (!on && enabledCount <= 1) {
      toast.info("Keep at least one module on");
      return;
    }
    setModuleEnabled(id, on);
  };

  return (
    <SettingsPageContainer
      title="Modules"
      description="Choose which modules show in the sidebar. Turning a module off hides it across your devices without deleting your data."
    >
      {optionalModules.length > 0 ? (
        <>
          <SettingsSection title="Core modules">
            {coreModules.map((mod) => (
              <ModuleRow
                key={mod.id}
                manifest={mod}
                enabledCount={enabledCount}
                onToggle={handleToggle}
              />
            ))}
          </SettingsSection>
          <SettingsSection title="Optional modules">
            {optionalModules.map((mod) => (
              <ModuleRow
                key={mod.id}
                manifest={mod}
                enabledCount={enabledCount}
                onToggle={handleToggle}
              />
            ))}
          </SettingsSection>
        </>
      ) : (
        <SettingsSection title="Modules">
          {modules.map((mod) => (
            <ModuleRow
              key={mod.id}
              manifest={mod}
              enabledCount={enabledCount}
              onToggle={handleToggle}
            />
          ))}
        </SettingsSection>
      )}
    </SettingsPageContainer>
  );
}

function ModuleRow({
  manifest,
  enabledCount,
  onToggle,
}: {
  manifest: ModuleManifest;
  enabledCount: number;
  onToggle: (id: string, on: boolean) => void;
}) {
  const navigate = useNavigate();
  const enabled = isModuleEnabled(manifest);
  const isLastEnabled = enabled && enabledCount <= 1;
  const settingsPane = MODULE_SETTINGS_PANES[manifest.id];

  return (
    <SettingsRow
      {...searchableSetting(moduleSearchAnchorId(manifest.id))}
      title={
        <span className="flex items-center gap-2.5">
          <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-foreground/[0.06] text-foreground">
            <ModuleGlyph id={manifest.id} className="size-4" />
          </span>
          <span>{manifest.title}</span>
          {manifest.defaultEnabled === false ? (
            <Badge variant="outline" size="sm">
              Optional
            </Badge>
          ) : null}
        </span>
      }
      description={manifest.description}
      control={
        <div className="flex items-center gap-2">
          {enabled && settingsPane ? (
            <HintTooltip label={`${manifest.title} settings`}>
              <IconButton
                label={`${manifest.title} settings`}
                onClick={() =>
                  void navigate({ to: "/settings/$pane", params: { pane: settingsPane } })
                }
              >
                <ChevronRightIcon className="size-4" />
              </IconButton>
            </HintTooltip>
          ) : null}
          <HintTooltip
            label={
              isLastEnabled
                ? "Keep at least one module on"
                : enabled
                  ? `Turn off ${manifest.title}`
                  : `Turn on ${manifest.title}`
            }
          >
            <span className="flex">
              <Switch
                checked={enabled}
                disabled={isLastEnabled || manifest.toggleable === false}
                onCheckedChange={(on) => onToggle(manifest.id, on)}
                aria-label={`${enabled ? "Turn off" : "Turn on"} ${manifest.title}`}
              />
            </span>
          </HintTooltip>
        </div>
      }
    />
  );
}
