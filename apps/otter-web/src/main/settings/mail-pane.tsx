import { useEffect, useRef, useState } from "react";
import { DEFAULT_SETTINGS } from "@otter/contracts";
import {
  getAdvanceDirection,
  setAdvanceDirection as persistAdvanceDirection,
  type AdvanceDirection,
} from "@otter/client/mail/advance-direction";
import type { NotificationsMode, SyncSettings } from "@otter/client/mail/api";
import {
  MARK_READ_DELAY,
  OPEN_MESSAGES_WITH_ARROWS,
  setInterfaceSetting,
  setInterfaceToggle,
  useInterfaceSetting,
  useInterfaceToggle,
} from "../theme/interface-settings";
import {
  availableExtensions,
  setExtensionEnabled,
  useDisabledExtensions,
} from "../extensions/registry";
import { features } from "../features";
import { osNames } from "../os-names";
import { appApi, type MailApp } from "../app-api";
import { SettingSlider } from "./appearance-pane";
import { ColorPicker } from "./mailbox-settings";
import { searchableSetting, type SettingsSearchItemId } from "./settings-search";
import { aliasMailboxesOf } from "@otter/client/mail/alias-mailboxes";
import { grantsService } from "@otter/client/mail/capabilities";
import { useNavigate } from "@tanstack/react-router";
import { useLatest } from "@otter/client/use-latest";
import { track } from "@otter/client/usage";
import { ArrowLeftIcon, ChevronRightIcon, GripVerticalIcon, PlusIcon } from "lucide-react";
import { Switch } from "@otter/ui/components/switch";
import {
  arrangeMailboxes,
  arrangementKey,
  deleteCustomMailbox,
  moveMailbox,
  saveCustomMailbox,
  setMailboxArrangement,
  tabDetail,
  tabLook,
  tabName,
  useCustomMailboxes,
  useMailboxArrangement,
  type MailboxArrangement,
  type MailboxTab,
} from "../mailboxes";
import {
  customMailboxLook,
  memberName,
  newCustomMailboxId,
  type CustomMailbox,
} from "@otter/client/mail/custom-mailboxes";
import { mailApi } from "@otter/client/mail/api";
import { toast } from "@otter/ui/components/toast";
import { useAccounts } from "@otter/client/mail/hooks";
import { getAccountColor, getAccountDisplayName } from "@otter/client/mail/account-style";
import type { MailAccount } from "@otter/client/mail/types";
import { StatusText, accountStatus } from "../mail/sync-health";
import { AccountAvatar, useSyncStatusOnly } from "./accounts-pane";
import { Button } from "@otter/ui/components/button";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { cn } from "@otter/ui/lib/utils";
import {
  SettingsPageContainer,
  SettingsResetButton,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
} from "@otter/ui/components/settings";
import { DraftInput } from "@otter/ui/components/input";

export function MailPane({ item }: { item?: string }) {
  const navigate = useNavigate();
  const accountsQuery = useAccounts();
  const accounts = accountsQuery.data ?? [];
  const arrangement = useMailboxArrangement();
  const customs = useCustomMailboxes();
  const tabs = arrangeMailboxes(accounts, arrangement, customs);
  const open = (tab: MailboxTab) =>
    void navigate({
      to: "/settings/$pane/$item",
      params: { pane: tab.custom ? "mail" : "accounts", item: tab.id },
    });
  const createCustom = () => {
    const id = newCustomMailboxId();
    const name = customs.some((c) => c.name === "Combined") ? "New mailbox" : "Combined";
    saveCustomMailbox({ id, name, mailboxes: "all" });
    track("custom_mailbox_created");
    return id;
  };
  // Asked for from elsewhere (the command palette): made once, then shown.
  const created = useRef(false);
  const createForEffect = useLatest(createCustom);
  const navigateForEffect = useLatest(navigate);
  useEffect(() => {
    if (item !== "new" || created.current) return;
    created.current = true;
    const id = createForEffect.current();
    void navigateForEffect.current({
      to: "/settings/$pane/$item",
      params: { pane: "mail", item: id },
      replace: true,
    });
  }, [item, createForEffect, navigateForEffect]);
  // An account's mailbox, or an address's, is set up on its page in Accounts.
  const elsewhere = tabs.find((tab) => !tab.custom && tab.id === item)?.id;
  useEffect(() => {
    if (!elsewhere) return;
    void navigateForEffect.current({
      to: "/settings/$pane/$item",
      params: { pane: "accounts", item: elsewhere },
      replace: true,
    });
  }, [elsewhere, navigateForEffect]);

  const custom = customs.find((c) => c.id === item);
  if (custom) {
    return (
      <SettingsPageContainer className="space-y-8">
        <div className="px-[17px]">
          <Button
            size="sm"
            variant="ghost-muted"
            className="-ml-2.5"
            onClick={() => void navigate({ to: "/settings/$pane", params: { pane: "mail" } })}
          >
            <ArrowLeftIcon />
            Mail
          </Button>
        </div>
        <CustomMailboxEditor
          key={custom.id}
          mailbox={custom}
          accounts={accounts.filter((a) => grantsService(a, "mail"))}
          onDeleted={() => void navigate({ to: "/settings/$pane", params: { pane: "mail" } })}
        />
      </SettingsPageContainer>
    );
  }
  return (
    <SettingsPageContainer
      title="Mail"
      description="Your mailboxes in the sidebar, and how mail is checked and read. Each account's name, signature and addresses are on its page in Accounts."
      action={
        <Button
          size="sm"
          variant="outline"
          onClick={() =>
            void navigate({
              to: "/settings/$pane/$item",
              params: { pane: "mail", item: createCustom() },
            })
          }
        >
          <PlusIcon className="size-3.5" />
          Custom mailbox
        </Button>
      }
    >
      {tabs.length > 0 ? (
        <MailboxList
          tabs={tabs}
          arrangement={arrangement}
          customs={customs}
          accounts={accounts}
          onOpen={(tab) => open(tab)}
        />
      ) : (
        <SettingsSection {...searchableSetting("mailboxes")}>
          <SettingsRow
            title={accountsQuery.isLoading ? "Loading mailboxes…" : "No mailboxes yet"}
            description="Add a Google, Microsoft or iCloud account, or any mailbox that works with IMAP, in Accounts."
            control={
              <Button
                size="sm"
                onClick={() =>
                  void navigate({ to: "/settings/$pane", params: { pane: "accounts" } })
                }
              >
                Accounts
              </Button>
            }
          />
        </SettingsSection>
      )}
      <MailBehavior />
      <MailFeatures />
    </SettingsPageContainer>
  );
}

/** Every mailbox in the sidebar's order, dragged into another, each turned on or off. */
function MailboxList({
  tabs,
  arrangement,
  customs,
  accounts,
  onOpen,
}: {
  tabs: MailboxTab[];
  arrangement: MailboxArrangement;
  customs: CustomMailbox[];
  accounts: MailAccount[];
  onOpen: (tab: MailboxTab) => void;
}) {
  const [dragged, setDragged] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ id: string; after: boolean } | null>(null);
  const isOn = (key: string) => !arrangement.off.includes(key);
  const toggle = (key: string, on: boolean) =>
    setMailboxArrangement({
      ...arrangement,
      off: on ? arrangement.off.filter((k) => k !== key) : [...arrangement.off, key],
    });
  const endDrag = () => {
    setDragged(null);
    setDrop(null);
  };
  return (
    <SettingsSection
      {...searchableSetting("mailboxes")}
      description="What the sidebar shows, in its order: drag one to move it. A mailbox turned off is hidden, and an account's stops syncing, on every device."
    >
      {tabs.map((tab) => {
        const key = arrangementKey(tab);
        const parentOn = !tab.alias || isOn(tab.account.email);
        const on = isOn(key) && parentOn;
        const dropHere = drop?.id === tab.id ? drop : null;
        return (
          <div
            key={tab.id}
            data-slot="settings-row"
            draggable
            onDragStart={(e) => {
              e.dataTransfer.effectAllowed = "move";
              e.dataTransfer.setData("text/plain", tabName(tab));
              setDragged(tab.id);
            }}
            onDragEnd={endDrag}
            onDragOver={(e) => {
              if (!dragged) return;
              e.preventDefault();
              if (dragged === tab.id) return setDrop(null);
              const box = e.currentTarget.getBoundingClientRect();
              setDrop({ id: tab.id, after: e.clientY > box.top + box.height / 2 });
            }}
            onDrop={(e) => {
              if (!dragged) return;
              e.preventDefault();
              const from = tabs.find((t) => t.id === dragged);
              if (drop && from) {
                setMailboxArrangement(
                  moveMailbox(
                    accounts,
                    arrangement,
                    customs,
                    arrangementKey(from),
                    key,
                    drop.after,
                  ),
                );
              }
              endDrag();
            }}
            className={cn(
              "group relative flex min-h-[60px] items-center gap-3 py-2.5 pr-4 pl-2 hover:bg-foreground/[0.03]",
              dragged === tab.id && "opacity-40",
            )}
          >
            {dropHere ? (
              <span
                aria-hidden
                className={cn(
                  "pointer-events-none absolute inset-x-2 z-20 h-0.5 rounded-full bg-primary",
                  dropHere.after ? "-bottom-px" : "-top-px",
                )}
              />
            ) : null}
            <button
              type="button"
              className="absolute inset-0 cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring"
              onClick={() => onOpen(tab)}
              aria-label={`Open ${tabName(tab)}`}
            />
            <GripVerticalIcon
              aria-hidden
              className="pointer-events-none size-4 shrink-0 cursor-grab text-muted-foreground/50 group-hover:text-muted-foreground"
            />
            <span className={cn("pointer-events-none contents", !on && "[&>*]:opacity-50")}>
              <AccountAvatar account={tabLook(tab)} size="lg" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm text-foreground">{tabName(tab)}</span>
                <span className="flex min-w-0 items-center gap-1.5 text-body leading-[18px] text-muted-foreground">
                  <TabDescription tab={tab} />
                  {on ? null : (
                    <>
                      <span aria-hidden>·</span>
                      <span className="shrink-0">Turned off</span>
                    </>
                  )}
                </span>
              </span>
            </span>
            <HintTooltip
              label={
                !parentOn
                  ? `Turn ${getAccountDisplayName(tab.account!)} on first`
                  : on
                    ? "Turn off"
                    : "Turn on"
              }
            >
              <span className="relative z-10 flex">
                <Switch
                  checked={on}
                  disabled={!parentOn}
                  onCheckedChange={(next) => toggle(key, next)}
                  aria-label={`${tabName(tab)} on`}
                />
              </span>
            </HintTooltip>
            <ChevronRightIcon className="pointer-events-none size-4 shrink-0 text-muted-foreground" />
          </div>
        );
      })}
    </SettingsSection>
  );
}

function TabDescription({ tab }: { tab: MailboxTab }) {
  if (tab.custom) {
    const names = tab.members.map(memberName);
    return (
      <span className="min-w-0 shrink truncate">
        {tab.custom.mailboxes === "all"
          ? "Every mailbox"
          : names.length > 0
            ? new Intl.ListFormat("en-GB").format(names)
            : "No mailboxes"}
      </span>
    );
  }
  if (tab.alias) {
    return (
      <span className="min-w-0 shrink truncate">
        {tab.alias.alias.address} · {tabDetail(tab)}
      </span>
    );
  }
  return <AccountDescription account={tab.account} />;
}

function AccountDescription({ account }: { account: MailAccount }) {
  const sync = useSyncStatusOnly(account.id);
  return (
    <>
      <span className="min-w-0 shrink truncate">{account.email}</span>
      <span aria-hidden>·</span>
      <StatusText status={accountStatus(account, sync.data)} className="shrink-0" />
    </>
  );
}

function CustomMailboxEditor({
  mailbox,
  accounts,
  onDeleted,
}: {
  mailbox: CustomMailbox;
  accounts: MailAccount[];
  onDeleted: () => void;
}) {
  const save = (patch: Partial<CustomMailbox>) => saveCustomMailbox({ ...mailbox, ...patch });
  const chosen = mailbox.mailboxes === "all" ? accounts.map((a) => a.id) : mailbox.mailboxes;
  const look = customMailboxLook(mailbox);
  const color = getAccountColor(look);
  return (
    <>
      <SettingsSection
        {...searchableSetting("custom-mailbox")}
        title={mailbox.name}
        icon={<AccountAvatar account={look} />}
      >
        <SettingsRow
          title="Name"
          description="Shown in the sidebar and the mailbox switcher."
          control={
            <DraftInput
              value={mailbox.name}
              onCommit={(name) => {
                if (name) save({ name });
              }}
              aria-label="Name of the custom mailbox"
              className="@min-[32rem]/settings-row:w-56"
            />
          }
        />
        <SettingsRow
          title="Color"
          resetAction={
            mailbox.color ? (
              <SettingsResetButton label="color" onClick={() => save({ color: undefined })} />
            ) : null
          }
          description="Its picture's, and the app's while it's open."
          control={
            <ColorPicker
              color={color}
              label={`Color for ${mailbox.name}`}
              onPick={(swatch) => save({ color: swatch })}
            />
          }
        />
      </SettingsSection>

      <SettingsSection
        title="Fed from"
        description="Its Inbox is all of theirs, and so on for Starred, Sent, Drafts, Archive, Junk and Trash."
      >
        <SettingsRow
          title="Every mailbox"
          description="Every account's, those you add later too."
          control={
            <Switch
              checked={mailbox.mailboxes === "all"}
              aria-label="Every mailbox"
              onCheckedChange={(all) => save({ mailboxes: all ? "all" : chosen })}
            />
          }
        />
        {mailbox.mailboxes === "all"
          ? null
          : accounts
              .flatMap((account) => [
                { id: account.id, name: getAccountDisplayName(account), detail: account.email },
                ...aliasMailboxesOf(account, accounts).map((alias) => ({
                  id: alias.id,
                  name: alias.name,
                  detail: `${alias.alias.address} · in ${getAccountDisplayName(account)}`,
                })),
              ])
              .map(({ id, name, detail }) => (
                <SettingsRow
                  key={id}
                  title={name}
                  description={detail}
                  control={
                    <Switch
                      checked={chosen.includes(id)}
                      aria-label={`${name} in ${mailbox.name}`}
                      onCheckedChange={(on) =>
                        save({
                          mailboxes: on ? [...chosen, id] : chosen.filter((c) => c !== id),
                        })
                      }
                    />
                  }
                />
              ))}
      </SettingsSection>

      <SettingsSection title="Delete">
        <SettingsRow
          title="Delete mailbox"
          description="Removes it from the sidebar. Its mail stays in the mailboxes it comes from."
          control={
            <Button
              size="sm"
              variant="destructive"
              onClick={() => {
                deleteCustomMailbox(mailbox.id);
                onDeleted();
              }}
            >
              Delete
            </Button>
          }
        />
      </SettingsSection>
    </>
  );
}

const NOTIFICATIONS_OPTIONS: { value: NotificationsMode; label: string }[] = [
  { value: "off", label: "Off" },
  { value: "inbox", label: "Inbox only" },
  { value: "all", label: "All new mail" },
];

const SYNC_INTERVAL_OPTIONS = [
  { value: 0, label: "Manually" },
  { value: 15, label: "Every 15 seconds" },
  { value: 30, label: "Every 30 seconds" },
  { value: 60, label: "Every minute" },
  { value: 300, label: "Every 5 minutes" },
  { value: 900, label: "Every 15 minutes" },
].map((o) => ({ value: String(o.value), label: o.label }));

const ADVANCE_DIRECTION_OPTIONS: { value: AdvanceDirection; label: string }[] = [
  { value: "next", label: "Next message" },
  { value: "previous", label: "Previous message" },
  { value: "none", label: "Don't select another message" },
];

/** How mail is checked, announced and read: the settings of core's that are Mail's. */
function MailBehavior() {
  const [settings, setSettings] = useState<SyncSettings | null>(null);
  const [advanceDirection, setAdvanceDirectionState] = useState(getAdvanceDirection);
  const openMessagesWithArrows = useInterfaceToggle(OPEN_MESSAGES_WITH_ARROWS);
  const markReadDelay = useInterfaceSetting(MARK_READ_DELAY);

  const load = () =>
    void mailApi.getSyncSettings().then(setSettings, (error: unknown) => {
      toast.error(`Failed to load mail settings: ${String(error)}`);
    });
  const loadForEffect = useLatest(load);
  useEffect(() => {
    loadForEffect.current();
    const off = window.desktopBridge.on("settings:changed", () => loadForEffect.current());
    const onStorage = () => setAdvanceDirectionState(getAdvanceDirection());
    window.addEventListener("storage", onStorage);
    return () => {
      off();
      window.removeEventListener("storage", onStorage);
    };
  }, [loadForEffect]);

  const save = (patch: Partial<SyncSettings>) => {
    console.log("[Settings:setMailSettings]", patch);
    setSettings((current) => (current ? { ...current, ...patch } : current));
    void mailApi.setSyncSettings(patch).catch((error: unknown) => {
      toast.error(`Failed to save: ${String(error)}`);
      load();
    });
  };
  const setAdvanceDirection = (value: string) => {
    const direction = value as AdvanceDirection;
    console.log("[Settings:setAdvanceDirection]", { direction });
    setAdvanceDirectionState(direction);
    persistAdvanceDirection(direction);
  };

  return (
    <>
      <SettingsSection title="New mail">
        <SettingsRow
          {...searchableSetting("sync-interval")}
          resetAction={
            settings && settings.syncIntervalSeconds !== DEFAULT_SETTINGS.syncIntervalSeconds ? (
              <SettingsResetButton
                label="check for new mail"
                onClick={() => save({ syncIntervalSeconds: DEFAULT_SETTINGS.syncIntervalSeconds })}
              />
            ) : null
          }
          description="Sync runs in the background at this cadence."
          control={
            <SettingsSelect
              value={settings ? String(settings.syncIntervalSeconds) : undefined}
              onValueChange={(v) => save({ syncIntervalSeconds: Number(v) })}
              options={SYNC_INTERVAL_OPTIONS}
              ariaLabel="Check for new mail"
            />
          }
        />
        <SettingsRow
          {...searchableSetting("notifications")}
          resetAction={
            settings && settings.notificationsMode !== DEFAULT_SETTINGS.notificationsMode ? (
              <SettingsResetButton
                label="notifications"
                onClick={() => save({ notificationsMode: DEFAULT_SETTINGS.notificationsMode })}
              />
            ) : null
          }
          description="Notify about new mail found by background sync."
          control={
            <SettingsSelect
              value={settings?.notificationsMode}
              onValueChange={(v) => save({ notificationsMode: v as NotificationsMode })}
              options={NOTIFICATIONS_OPTIONS}
              ariaLabel="Notifications"
            />
          }
        />
        {features.dockBadge ? (
          <SettingsRow
            {...searchableSetting("dock-badge")}
            resetAction={
              settings && settings.dockBadgeEnabled !== DEFAULT_SETTINGS.dockBadgeEnabled ? (
                <SettingsResetButton
                  label="dock badge"
                  onClick={() => save({ dockBadgeEnabled: DEFAULT_SETTINGS.dockBadgeEnabled })}
                />
              ) : null
            }
            description="A badge with the number of unread messages in your inboxes."
            control={
              <Switch
                checked={settings?.dockBadgeEnabled ?? DEFAULT_SETTINGS.dockBadgeEnabled}
                onCheckedChange={(checked) => save({ dockBadgeEnabled: checked })}
                aria-label="Show unread count on Dock icon"
              />
            }
          />
        ) : null}
      </SettingsSection>

      <SettingsSection title="Reading">
        <SettingsRow
          {...searchableSetting("advance-direction")}
          resetAction={
            advanceDirection !== "next" ? (
              <SettingsResetButton
                label="after archive, delete, or move"
                onClick={() => setAdvanceDirection("next")}
              />
            ) : null
          }
          description="Which message to select next in the list."
          control={
            <SettingsSelect
              value={advanceDirection}
              onValueChange={setAdvanceDirection}
              options={ADVANCE_DIRECTION_OPTIONS}
              ariaLabel="After archive, delete, or move"
            />
          }
        />
        <SettingsRow
          {...searchableSetting("open-messages-with-arrows")}
          resetAction={
            openMessagesWithArrows !== OPEN_MESSAGES_WITH_ARROWS.defaultValue ? (
              <SettingsResetButton
                label="open messages with arrow keys"
                onClick={() =>
                  setInterfaceToggle(
                    OPEN_MESSAGES_WITH_ARROWS,
                    OPEN_MESSAGES_WITH_ARROWS.defaultValue,
                  )
                }
              />
            ) : null
          }
          description="When no email is open, arrows and J/K open messages as you browse. Turn off to highlight rows, then press Enter or click to open."
          control={
            <Switch
              aria-label="Open messages with arrow keys"
              checked={openMessagesWithArrows}
              onCheckedChange={(value) => setInterfaceToggle(OPEN_MESSAGES_WITH_ARROWS, value)}
            />
          }
        />
        <SettingsRow
          {...searchableSetting("mark-read-delay")}
          description="How long to wait before marking an email read when browsing with the keyboard. Clicking or pressing Enter marks it read immediately."
          control={
            <div className="w-full sm:w-52">
              <SettingSlider
                id="mark-read-delay-slider"
                label="Mark as read delay"
                value={markReadDelay}
                valueLabel={`${markReadDelay / 1000} s`}
                min={MARK_READ_DELAY.min}
                max={MARK_READ_DELAY.max}
                step={MARK_READ_DELAY.step}
                onChange={(value) => setInterfaceSetting(MARK_READ_DELAY, value)}
              />
            </div>
          }
          resetAction={
            markReadDelay !== MARK_READ_DELAY.defaultValue ? (
              <SettingsResetButton
                label="mark as read delay"
                onClick={() => setInterfaceSetting(MARK_READ_DELAY, MARK_READ_DELAY.defaultValue)}
              />
            ) : null
          }
        />
      </SettingsSection>

      {features.defaultMailApp ? <DefaultMailAppSection /> : null}
    </>
  );
}

const MAIL_FEATURE_SEARCH_IDS: ReadonlySet<string> = new Set([
  "sign-in-codes",
  "calendar-invites",
  "translation",
]);

function MailFeatures() {
  const disabled = useDisabledExtensions();
  const mailFeatures = availableExtensions().filter((ext) => ext.manifest.category === "mail");
  if (mailFeatures.length === 0) return null;

  return (
    <>
      <SettingsSection title="Features">
        {mailFeatures.map((ext) => {
          const { id, name, description } = ext.manifest;
          const enabled = !disabled.has(id);
          const searchProps = MAIL_FEATURE_SEARCH_IDS.has(id)
            ? searchableSetting(id as SettingsSearchItemId)
            : { id, title: name };
          return (
            <SettingsRow
              key={id}
              {...searchProps}
              title={name}
              description={description}
              control={
                <Switch
                  checked={enabled}
                  onCheckedChange={(on) => {
                    console.log("[Settings:setMailFeature]", { id, on });
                    setExtensionEnabled(id, on);
                  }}
                  aria-label={`${enabled ? "Turn off" : "Turn on"} ${name}`}
                />
              }
            />
          );
        })}
      </SettingsSection>
      {mailFeatures.map((ext) => {
        if (disabled.has(ext.manifest.id) || !ext.Settings) return null;
        const FeatureSettings = ext.Settings;
        return <FeatureSettings key={ext.manifest.id} />;
      })}
    </>
  );
}

function DefaultMailAppSection() {
  const [apps, setApps] = useState<MailApp[] | null>(null);
  const [defaultId, setDefaultId] = useState<string | null>(null);
  const load = () =>
    void appApi.listMailApps().then(
      (result) => {
        setApps(result.apps);
        setDefaultId(result.defaultId);
      },
      (error: unknown) => console.log("[Settings:listMailApps] failed", { error: String(error) }),
    );
  const loadForEffect = useLatest(load);
  useEffect(() => loadForEffect.current(), [loadForEffect]);
  const choose = (id: string) => {
    setDefaultId(id);
    console.log("[Settings:setDefaultMailApp]", { id });
    void appApi
      .setDefaultMailApp(id)
      .catch((error: unknown) => toast.error(`Failed to change default mail app: ${String(error)}`))
      // macOS may still put a consent dialog in the way: read back what it chose.
      .finally(load);
  };
  return (
    <SettingsSection title="System">
      <SettingsRow
        {...searchableSetting("default-mail-app")}
        description={`Which app opens mailto: links across ${osNames.system}.`}
        control={
          <SettingsSelect
            value={defaultId ?? undefined}
            onValueChange={choose}
            options={(apps ?? []).map((app) => ({ value: app.id, label: app.name }))}
            placeholder={apps ? "None" : undefined}
            ariaLabel="Default email app"
          />
        }
      />
    </SettingsSection>
  );
}
