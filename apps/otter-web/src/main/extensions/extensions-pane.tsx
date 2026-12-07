import { type ExtensionCategory } from "@otter/contracts/extensions";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ArrowLeftIcon, ChevronRightIcon, PuzzleIcon, ShieldIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Switch } from "@otter/ui/components/switch";

import { settingsPaneLabel } from "../settings/settings-search";
import {
  availableExtensions,
  setExtensionEnabled,
  settingsPaneOf,
  useDisabledExtensions,
  type ModulePane,
} from "./registry";
import type { UiExtension } from "./types";
import { Button } from "@otter/ui/components/button";
import { cn } from "@otter/ui/lib/utils";
import { SettingsPageContainer, SettingsSection } from "@otter/ui/components/settings";

type Entry = { extension: UiExtension; enabled: boolean };

const hasPage = ({ extension }: Entry) => Boolean(extension.Settings);

/** The extensions besides the agents' (each agent you add has its own page in Agents). */
function useEntries(): { entries: Entry[]; setEnabled: (entry: Entry, on: boolean) => void } {
  const disabled = useDisabledExtensions();
  const entries = availableExtensions()
    .filter((extension) => !extension.agent)
    .map((extension) => ({ extension, enabled: !disabled.has(extension.manifest.id) }));
  const setEnabled = (entry: Entry, on: boolean) => {
    const { id } = entry.extension.manifest;
    console.log("[Settings:setExtensionEnabled]", { id, on });
    setExtensionEnabled(id, on);
  };
  return { entries, setEnabled };
}

function ExtensionIcon({ extension, size }: { extension: UiExtension; size: "sm" | "lg" }) {
  const Icon = extension.Icon ?? PuzzleIcon;
  return (
    <span
      className={cn(
        "flex shrink-0 items-center justify-center bg-foreground/[0.06] text-foreground",
        size === "lg" ? "size-12 rounded-xl" : "size-9 rounded-lg",
      )}
    >
      <Icon className={size === "lg" ? "size-6" : "size-[18px]"} />
    </span>
  );
}

function EnabledSwitch({
  entry,
  setEnabled,
}: {
  entry: Entry;
  setEnabled: (entry: Entry, on: boolean) => void;
}) {
  const { name } = entry.extension.manifest;
  return (
    <Switch
      checked={entry.enabled}
      onCheckedChange={(checked: boolean) => setEnabled(entry, Boolean(checked))}
      aria-label={`${entry.enabled ? "Turn off" : "Turn on"} ${name}`}
    />
  );
}

export function ExtensionCategoryPane({
  category,
  item,
  title,
  description,
  action,
  children,
}: {
  category: ExtensionCategory;
  item?: string;
  title: string;
  description: string;
  action?: ReactNode;
  children?: ReactNode;
}) {
  const { entries, setEnabled } = useEntries();
  const plugins = entries.filter((e) => e.extension.manifest.category === category);
  const entry = item ? entries.find((e) => e.extension.manifest.id === item) : undefined;
  if (entry && hasPage(entry))
    return <ExtensionPage key={item} entry={entry} setEnabled={setEnabled} />;
  return (
    <SettingsPageContainer title={title} description={description} action={action}>
      {children}
      <ExtensionListSection entries={plugins} setEnabled={setEnabled} linked />
    </SettingsPageContainer>
  );
}

/** A module's page (Drive, Accounting): its plugin's settings are the page, not a page of their own. */
export function ModuleSettingsPane({ module }: { module: ModulePane }) {
  const { entries, setEnabled } = useEntries();
  const entry = entries.find((e) => e.extension === module.extension);
  if (!entry) return null;
  return (
    <SettingsPageContainer title={module.title} description={entry.extension.manifest.description}>
      {entry.enabled ? <ExtensionSettings entry={entry} /> : null}
      <ExtensionListSection entries={[entry]} setEnabled={setEnabled} linked={false} />
    </SettingsPageContainer>
  );
}

function ExtensionListSection({
  entries,
  setEnabled,
  linked,
}: {
  entries: Entry[];
  setEnabled: (entry: Entry, on: boolean) => void;
  linked: boolean;
}) {
  const navigate = useNavigate();
  return (
    <SettingsSection title="Plugins">
      {entries.map((e) => {
        const { id } = e.extension.manifest;
        return (
          <ExtensionListRow
            key={id}
            entry={e}
            setEnabled={setEnabled}
            onOpen={
              linked && hasPage(e)
                ? () =>
                    void navigate({
                      to: "/settings/$pane/$item",
                      params: { pane: settingsPaneOf(e.extension.manifest), item: id },
                    })
                : undefined
            }
          />
        );
      })}
    </SettingsSection>
  );
}

function ExtensionListRow({
  entry,
  setEnabled,
  onOpen,
}: {
  entry: Entry;
  setEnabled: (entry: Entry, on: boolean) => void;
  onOpen?: () => void;
}) {
  const { manifest } = entry.extension;
  return (
    <div
      data-slot="settings-row"
      className={cn(
        "group relative flex items-center gap-3 px-4 py-3",
        onOpen && "hover:bg-foreground/[0.03]",
      )}
    >
      {onOpen ? (
        <button
          type="button"
          onClick={onOpen}
          aria-label={`Set up ${manifest.name}`}
          className="absolute inset-0 cursor-pointer rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-inset"
        />
      ) : null}
      <span
        className={cn(
          "pointer-events-none flex min-w-0 flex-1 items-center gap-3",
          !entry.enabled && "opacity-60",
        )}
      >
        <ExtensionIcon extension={entry.extension} size="sm" />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-2">
            <span className="truncate text-sm text-foreground">{manifest.name}</span>
          </span>
          <span className="mt-0.5 flex items-center gap-1.5 text-body leading-[18px] text-muted-foreground">
            <span className="line-clamp-1">{manifest.description}</span>
          </span>
        </span>
      </span>
      <span className="relative flex shrink-0 items-center gap-3">
        <EnabledSwitch entry={entry} setEnabled={setEnabled} />
        {onOpen ? (
          <ChevronRightIcon className="pointer-events-none size-4 text-muted-foreground" />
        ) : null}
      </span>
    </div>
  );
}

function ExtensionPage({
  entry,
  setEnabled,
}: {
  entry: Entry;
  setEnabled: (entry: Entry, on: boolean) => void;
}) {
  const navigate = useNavigate();
  const { extension } = entry;
  const { manifest } = extension;
  const pane = settingsPaneOf(manifest);

  return (
    <SettingsPageContainer className="space-y-8">
      <div className="space-y-5 px-[17px]">
        <Button
          size="sm"
          variant="ghost-muted"
          className="-ml-2.5"
          onClick={() => void navigate({ to: "/settings/$pane", params: { pane } })}
        >
          <ArrowLeftIcon />
          {settingsPaneLabel(pane)}
        </Button>
        <header className="flex items-center gap-4">
          <ExtensionIcon extension={extension} size="lg" />
          <div className="min-w-0 flex-1">
            <h1
              data-slot="settings-page-title"
              className="text-2xl font-medium leading-7 tracking-[-0.01em] text-foreground"
            >
              {manifest.name}
            </h1>
            <p className="mt-0.5 text-sm text-muted-foreground">{manifest.description}</p>
          </div>
          <EnabledSwitch entry={entry} setEnabled={setEnabled} />
        </header>
        <p className="flex items-start gap-2 text-body leading-[18px] text-muted-foreground">
          <ShieldIcon className="mt-px size-3.5 shrink-0" />
          {manifest.dataUse}
        </p>
      </div>
      <ExtensionSettings entry={entry} />
    </SettingsPageContainer>
  );
}

function ExtensionSettings({ entry }: { entry: Entry }) {
  const Settings = entry.extension.Settings;
  return Settings ? <Settings /> : null;
}

export function connectionExtensions(): readonly UiExtension[] {
  return availableExtensions().filter((e) => e.manifest.category === "connection" && e.connection);
}

export function ConnectionExtensionPage({ id }: { id: string }) {
  const { entries, setEnabled } = useEntries();
  const entry = entries.find((e) => e.extension.manifest.id === id);
  if (!entry || !hasPage(entry)) return null;
  return <ExtensionPage key={id} entry={entry} setEnabled={setEnabled} />;
}

/** The services connected here (Todoist…), listed with the accounts; the rest are in Add account. */
export function ConnectedServiceRows() {
  const { entries } = useEntries();
  const navigate = useNavigate();
  return entries
    .filter(
      (e) => e.enabled && e.extension.manifest.category === "connection" && e.extension.connection,
    )
    .map((entry) => (
      <ConnectedServiceRow
        key={entry.extension.manifest.id}
        entry={entry}
        onOpen={() =>
          void navigate({
            to: "/settings/$pane/$item",
            params: { pane: "accounts", item: entry.extension.manifest.id },
          })
        }
      />
    ));
}

function ConnectedServiceRow({ entry, onOpen }: { entry: Entry; onOpen: () => void }) {
  const { manifest, connection } = entry.extension;
  if (!useQuery(connection!.status).data?.connected) return null;
  return (
    <div
      data-slot="settings-row"
      className="group relative flex min-h-[60px] items-center gap-3 px-4 py-2.5 hover:bg-foreground/[0.03]"
    >
      <button
        type="button"
        onClick={onOpen}
        aria-label={`Open ${manifest.name}`}
        className="absolute inset-0 cursor-pointer rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-inset"
      />
      <span className="pointer-events-none flex min-w-0 flex-1 items-center gap-3">
        <ExtensionIcon extension={entry.extension} size="sm" />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-baseline gap-2 text-sm text-foreground">
            <span className="truncate">{manifest.name}</span>
            <span className="shrink-0 text-xs text-muted-foreground">{connection!.provides}</span>
          </span>
          <span className="block text-body leading-[18px] text-muted-foreground">
            Connected on this device
          </span>
        </span>
      </span>
      <ChevronRightIcon className="pointer-events-none size-4 text-muted-foreground" />
    </div>
  );
}
