import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ArrowLeftIcon, ChevronRightIcon, PuzzleIcon, ShieldIcon } from "lucide-react";
import { Switch } from "@otter/ui/components/switch";

import { availableExtensions, setExtensionEnabled, useDisabledExtensions } from "./registry";
import type { UiExtension } from "./types";
import { Button } from "@otter/ui/components/button";
import { cn } from "@otter/ui/lib/utils";
import { SettingsPageContainer } from "@otter/ui/components/settings";

type Entry = { extension: UiExtension; enabled: boolean };

/** The connections (Todoist…): each has its page in Accounts. */
function useEntries(): { entries: Entry[]; setEnabled: (entry: Entry, on: boolean) => void } {
  const disabled = useDisabledExtensions();
  const entries = connectionExtensions().map((extension) => ({
    extension,
    enabled: !disabled.has(extension.manifest.id),
  }));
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

  return (
    <SettingsPageContainer className="space-y-8">
      <div className="space-y-5 px-[17px]">
        <Button
          size="sm"
          variant="ghost-muted"
          className="-ml-2.5"
          onClick={() => void navigate({ to: "/settings/$pane", params: { pane: "accounts" } })}
        >
          <ArrowLeftIcon />
          Accounts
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
  if (!entry?.extension.Settings) return null;
  return <ExtensionPage key={id} entry={entry} setEnabled={setEnabled} />;
}

/** The services connected here (Todoist…), listed with the accounts; the rest are in Add account. */
export function ConnectedServiceRows() {
  const { entries } = useEntries();
  const navigate = useNavigate();
  return entries
    .filter((e) => e.enabled)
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
