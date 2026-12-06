import { useEffect, useState, type ComponentType, type ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Avatar, AvatarFallback, AvatarImage } from "@otter/ui/components/avatar";
import { Dialog } from "@otter/ui/components/dialog";
import { Text } from "@otter/ui/components/text";
import {
  ArrowLeftIcon,
  ChevronRightIcon,
  CircleUserRoundIcon,
  PlusIcon,
  RefreshCwIcon,
  RotateCwIcon,
} from "lucide-react";
import { aliasMailboxesOf, type AliasMailboxEntry } from "@otter/client/mail/alias-mailboxes";
import { AliasMailboxEditor, MailboxEditor } from "./mailbox-settings";
import { OtterAccountPane, OtterAvatar, useOtterServices } from "./otter-account-pane";
import { CalendarOutlineIcon, MailOutlineIcon } from "../mail/app-icons";
import { WorkspaceIcon } from "../extensions/workspace-icon";
import { mailApi } from "@otter/client/mail/api";
import { useOtterAccount } from "@otter/client/otter-account";
import { toast } from "@otter/ui/components/toast";
import {
  syncStatusPollMs,
  useAccounts,
  useAddAccount,
  useRemoveAccount,
} from "@otter/client/mail/hooks";
import { AddMailboxMenu, ImapPasswordForm } from "../mail/add-mailbox";
import { AllowAccessButton, needsOf, useConnections } from "../mail/allow-access";
import {
  ConnectedServiceRows,
  ConnectionExtensionPage,
  connectionExtensions,
} from "../extensions/extensions-pane";
import { setMailboxOn, useMailboxArrangement } from "../mailboxes";
import {
  calendarPreferences,
  setCalendarPreference,
  useCalendarPreferences,
} from "../calendar/preferences";
import { ProviderMark } from "../mail/provider-mark";
import {
  grantsService,
  mailServerName,
  signInAgain,
  signInName,
  signInProvider,
  signsInWithPassword,
} from "@otter/client/mail/capabilities";
import {
  getAccountColor,
  getAccountDisplayName,
  getAccountPicture,
} from "@otter/client/mail/account-style";
import type { MailAccount, SyncStatus } from "@otter/client/mail/types";
import { ACCOUNT_SERVICES, type ResourceKind } from "@otter/contracts";
import { StatusText, accountStatus, needsSignIn } from "../mail/sync-health";
import { searchableSetting } from "./settings-search";
import { DropdownMenuItem } from "@otter/ui/components/dropdown-menu";
import { Button } from "@otter/ui/components/button";
import { Switch } from "@otter/ui/components/switch";
import { cn } from "@otter/ui/lib/utils";
import {
  SettingsGroup,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "@otter/ui/components/settings";

export function useSyncStatusOnly(accountId: string) {
  return useQuery<SyncStatus>({
    queryKey: ["gmail:syncStatus", accountId],
    queryFn: () => mailApi.getSyncStatus(accountId),
    refetchInterval: (query) => syncStatusPollMs(query.state.data),
  });
}

export function AccountAvatar({
  account,
  size = "md",
}: {
  account: MailAccount;
  size?: "md" | "lg";
}) {
  const displayName = getAccountDisplayName(account);
  const picture = getAccountPicture(account);
  return (
    <span className="relative shrink-0">
      <Avatar size={size}>
        {picture ? (
          <AvatarImage src={picture} alt={displayName} referrerPolicy="no-referrer" />
        ) : null}
        <AvatarFallback
          className="font-bold text-white"
          style={{ background: getAccountColor(account) }}
        >
          {(displayName[0] ?? "?").toUpperCase()}
        </AvatarFallback>
      </Avatar>
      <span
        aria-hidden
        className="absolute -bottom-0.5 -right-0.5 size-2.5 rounded-full ring-2 ring-card"
        style={{ backgroundColor: getAccountColor(account) }}
      />
    </span>
  );
}

/** Signs in to the account again, asking for what its sign-in has. */
function SignInAgainButton({ account, label }: { account: MailAccount; label: string }) {
  const signIn = useAddAccount(signInProvider(account));
  if (signIn.isPending) {
    return (
      <Button size="sm" onClick={() => void mailApi.cancelAddAccount()}>
        Cancel sign-in
      </Button>
    );
  }
  return (
    <Button
      size="sm"
      variant="primary"
      onClick={() =>
        void signIn.mutateAsync(signInAgain(account)).catch((err: unknown) => {
          toast.error(`Couldn't sign in to ${account.email}`, {
            description: err instanceof Error ? err.message : String(err),
          });
        })
      }
    >
      {label}
    </Button>
  );
}

type SignInProvider = "gmail" | "outlook";

const PROVIDER_NAMES: Record<SignInProvider, string> = { gmail: "Google", outlook: "Microsoft" };

/**
 * Adds an account from a menu of kinds. Google and Microsoft first ask what it's for, as macOS's
 * Internet Accounts does, so their sign-in asks only for those services.
 */
function AddAccountButton({
  services,
  onAdded,
}: {
  services: ReactNode;
  onAdded: (account: MailAccount) => void;
}) {
  const google = useAddAccount("gmail");
  const microsoft = useAddAccount("outlook");
  const [choosing, setChoosing] = useState<SignInProvider | null>(null);
  if (google.isPending || microsoft.isPending) {
    return (
      <Button size="sm" onClick={() => void mailApi.cancelAddAccount()}>
        Cancel sign-in
      </Button>
    );
  }
  const signIn = (provider: SignInProvider, chosen: ResourceKind[]) => {
    setChoosing(null);
    const mutation = provider === "outlook" ? microsoft : google;
    void mutation.mutateAsync({ services: chosen }).then(
      (account) => {
        if (!account) return;
        applyChosenServices(account, chosen);
        onAdded(account);
      },
      (err: unknown) =>
        toast.error("Couldn't add the account", {
          description: err instanceof Error ? err.message : String(err),
        }),
    );
  };
  return (
    <>
      <AddMailboxMenu
        onGmail={() => setChoosing("gmail")}
        onOutlook={() => setChoosing("outlook")}
        onAdded={onAdded}
        align="end"
        services={services}
      >
        <Button size="sm" variant="outline">
          <PlusIcon className="size-3.5" />
          Add account
        </Button>
      </AddMailboxMenu>
      {choosing ? (
        <ChooseServices
          provider={choosing}
          onCancel={() => setChoosing(null)}
          onContinue={(chosen) => signIn(choosing, chosen)}
        />
      ) : null}
    </>
  );
}

/** Before signing in to Google or Microsoft: what the account is for. */
function ChooseServices({
  provider,
  onCancel,
  onContinue,
}: {
  provider: SignInProvider;
  onCancel: () => void;
  onContinue: (services: ResourceKind[]) => void;
}) {
  const [chosen, setChosen] = useState<Record<ResourceKind, boolean>>({
    mail: true,
    calendar: true,
  });
  const services = ACCOUNT_SERVICES.filter((kind) => chosen[kind]);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
      title={`Add a ${PROVIDER_NAMES[provider]} account`}
      description={`Choose what Otter uses it for. ${PROVIDER_NAMES[provider]} asks you to allow only that, and you can change it later on its page in Accounts.`}
      confirmLabel="Continue"
      confirmDisabled={services.length === 0}
      onConfirm={() => onContinue(services)}
    >
      <SettingsGroup>
        {ACCOUNT_SERVICES.map((kind) => {
          const Icon = SERVICE_ICONS[kind];
          return (
            <label
              key={kind}
              data-slot="settings-row"
              className="flex cursor-pointer items-center gap-3 px-4 py-2.5"
            >
              <Icon className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1">
                <span className="block text-sm text-foreground">{RESOURCE_NAMES[kind]}</span>
                <span className="block text-body leading-[18px] text-muted-foreground">
                  {RESOURCE_USES[kind]}
                </span>
              </span>
              <Switch
                checked={chosen[kind]}
                onCheckedChange={(on) => setChosen((c) => ({ ...c, [kind]: on }))}
                aria-label={RESOURCE_NAMES[kind]}
              />
            </label>
          );
        })}
      </SettingsGroup>
    </Dialog>
  );
}

/** What was chosen at sign-in is what's on, on every device (an account added again included). */
function applyChosenServices(account: MailAccount, services: ResourceKind[]) {
  setMailboxOn(account.email, services.includes("mail"));
  const off = calendarPreferences().off.filter((id) => id !== account.id);
  setCalendarPreference("off", services.includes("calendar") ? off : [...off, account.id]);
}

const SERVICE_ICONS: Record<ResourceKind, ComponentType<{ className?: string }>> = {
  mail: MailOutlineIcon,
  calendar: CalendarOutlineIcon,
};

const DriveIcon = (props: { className?: string }) => <WorkspaceIcon id="drive" {...props} />;

/** A row's services as icons, dimmed while off. */
function ServiceIcons({
  services,
}: {
  services: { label: string; Icon: ComponentType<{ className?: string }>; on: boolean }[];
}) {
  return (
    <span className="flex shrink-0 items-center gap-1 text-muted-foreground">
      {services.map(({ label, Icon, on }) => (
        <Icon key={label} aria-hidden className={cn("size-3.5", !on && "opacity-30")} />
      ))}
      <span className="sr-only">
        {services
          .filter((s) => s.on)
          .map((s) => s.label)
          .join(", ") || "Nothing turned on"}
      </span>
    </span>
  );
}

const RESOURCE_NAMES = { mail: "Mail", calendar: "Calendar" } as const;

const RESOURCE_USES: Record<ResourceKind, string> = {
  mail: "Its mail in the sidebar, synced on every device.",
  calendar: "Its calendars in Calendar, with their reminders.",
};

/**
 * Which of an account's services Otter uses, on every device: its mail is a mailbox turned on
 * or off (as in Mail), its calendar `calendar:off`.
 */
function useServices(account: MailAccount) {
  const arrangement = useMailboxArrangement();
  const calendarOff = useCalendarPreferences().off;
  const isOn = (kind: ResourceKind) =>
    grantsService(account, kind) &&
    (kind === "mail"
      ? !arrangement.off.includes(account.email)
      : !calendarOff.includes(account.id));
  const set = (kind: ResourceKind, on: boolean) => {
    console.log("[Settings:setService]", { accountId: account.id, kind, on });
    if (kind === "mail") {
      setMailboxOn(account.email, on);
    } else {
      const off = calendarOff.filter((id) => id !== account.id);
      setCalendarPreference("off", on ? off : [...off, account.id]);
    }
  };
  return { isOn, set };
}

/** Settings found by search that are an account's: they open the first account's page. */
const ACCOUNT_SETTINGS = new Set(
  (
    [
      "mailbox-status",
      "account-services",
      "mailbox-display-name",
      "mailbox-color",
      "mailbox-picture",
      "signature",
      "send-as",
      "own-mailbox",
      "alias-mail-in-parent",
      "alias-mailbox",
      "remove-mailbox",
    ] as const
  ).map((id) => searchableSetting(id).id),
);

export function AccountsPane({ item, target }: { item?: string; target?: string }) {
  const navigate = useNavigate();
  const accounts = useAccounts().data ?? [];
  const account = accounts.find((a) => a.id === item);
  const opens = !item && target && ACCOUNT_SETTINGS.has(target) ? accounts[0]?.id : undefined;
  useEffect(() => {
    if (!opens) return;
    void navigate({
      to: "/settings/$pane/$item",
      params: { pane: "accounts", item: opens },
      search: { target },
      replace: true,
    });
  }, [opens, target, navigate]);
  const alias = accounts.flatMap((a) => aliasMailboxesOf(a, accounts)).find((a) => a.id === item);
  if (item === OTTER_ACCOUNT) return <OtterAccountPane />;
  if (account) return <AccountPage key={account.id} account={account} />;
  if (alias) return <AliasPage key={alias.id} entry={alias} />;
  if (item) return <ConnectionExtensionPage id={item} />;
  return <AccountsHub />;
}

/** The Otter account's page, beside the accounts': `/settings/accounts/otter`. */
const OTTER_ACCOUNT = "otter";

function BackToAccounts({ to = "Accounts", item }: { to?: string; item?: string }) {
  const navigate = useNavigate();
  return (
    <Button
      size="sm"
      variant="ghost-muted"
      className="-ml-2.5"
      onClick={() =>
        void navigate(
          item
            ? { to: "/settings/$pane/$item", params: { pane: "accounts", item } }
            : { to: "/settings/$pane", params: { pane: "accounts" } },
        )
      }
    >
      <ArrowLeftIcon />
      {to}
    </Button>
  );
}

function AliasPage({ entry }: { entry: AliasMailboxEntry }) {
  const navigate = useNavigate();
  return (
    <SettingsPageContainer className="space-y-8">
      <div className="px-[17px]">
        <BackToAccounts to={entry.parent.email} item={entry.parent.id} />
      </div>
      <AliasMailboxEditor
        entry={entry}
        onStop={() =>
          void navigate({
            to: "/settings/$pane/$item",
            params: { pane: "accounts", item: entry.parent.id },
            replace: true,
          })
        }
      />
    </SettingsPageContainer>
  );
}

function AccountsHub() {
  const navigate = useNavigate();
  const accountsQuery = useAccounts();
  const accounts = accountsQuery.data ?? [];
  const open = (item: string) =>
    void navigate({ to: "/settings/$pane/$item", params: { pane: "accounts", item } });
  return (
    <SettingsPageContainer
      searchId={searchableSetting("connections").id}
      title="Accounts"
      description="Your Otter account, and the accounts you've signed in to with what Otter uses from each."
      action={
        <AddAccountButton
          onAdded={(account) => open(account.id)}
          services={connectionExtensions().map((extension) => {
            const Icon = extension.Icon;
            return (
              <DropdownMenuItem
                key={extension.manifest.id}
                icon={Icon ? <Icon /> : undefined}
                onClick={() => open(extension.manifest.id)}
              >
                {extension.manifest.name}
              </DropdownMenuItem>
            );
          })}
        />
      }
    >
      <SettingsSection title="Otter account">
        <OtterAccountRow onOpen={() => open(OTTER_ACCOUNT)} />
      </SettingsSection>
      <SettingsSection title="Connected accounts">
        {accounts.length > 0 ? (
          accounts.map((account) => (
            <AccountRow key={account.id} account={account} onOpen={() => open(account.id)} />
          ))
        ) : (
          <SettingsRow
            title={accountsQuery.isLoading ? "Loading accounts…" : "No accounts yet"}
            description="Add a Google, Microsoft or iCloud account, or any mailbox that works with IMAP, and choose what Otter uses from it."
          />
        )}
        <ConnectedServiceRows />
      </SettingsSection>
    </SettingsPageContainer>
  );
}

function OtterAccountRow({ onOpen }: { onOpen: () => void }) {
  const state = useOtterAccount();
  const user = state?.user;
  const { drive } = useOtterServices();
  return (
    <div
      data-slot="settings-row"
      className="relative flex min-h-[60px] items-center gap-3 px-4 py-2.5 hover:bg-foreground/[0.03]"
    >
      <button
        type="button"
        className="absolute inset-0 cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring"
        onClick={onOpen}
        aria-label="Open Otter account"
      />
      <span className="pointer-events-none contents">
        {user ? (
          <OtterAvatar user={user} className="size-8" />
        ) : (
          <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-foreground/[0.06]">
            <CircleUserRoundIcon className="size-4 text-muted-foreground" />
          </span>
        )}
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-1.5 text-sm text-foreground">
            <span className="truncate">
              {user ? (user.name ?? user.email) : "Sign in to Otter"}
            </span>
            {user ? (
              <ServiceIcons
                services={[
                  { label: "Sync", Icon: RefreshCwIcon, on: true },
                  ...(drive === null ? [] : [{ label: "Drive", Icon: DriveIcon, on: drive }]),
                ]}
              />
            ) : null}
          </span>
          <span className="block truncate text-body leading-[18px] text-muted-foreground">
            {user ? user.email : "Your mailboxes, agents, chats and drives on every device you use"}
          </span>
        </span>
        <ChevronRightIcon className="size-4 text-muted-foreground" />
      </span>
    </div>
  );
}

/** An account without mail has no mail sync to report: only whether it's signed in. */
function SignInState({ account }: { account: MailAccount }) {
  return <span className="shrink-0">{account.signedOut ? "Signed out" : "Signed in"}</span>;
}

function AccountRow({ account, onOpen }: { account: MailAccount; onOpen: () => void }) {
  const sync = useSyncStatusOnly(account.id);
  const status = accountStatus(account, sync.data);
  const connection = useConnections().data?.find((c) => c.id === account.id);
  const { isOn } = useServices(account);
  const needsPermission = needsOf(connection ? [connection] : undefined, account.id).length > 0;

  return (
    <div
      data-slot="settings-row"
      className="relative flex min-h-[60px] items-center gap-3 px-4 py-2.5 hover:bg-foreground/[0.03]"
    >
      <button
        type="button"
        className="absolute inset-0 cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring"
        onClick={onOpen}
        aria-label={`Open ${account.email}`}
      />
      <span className="pointer-events-none contents">
        <AccountAvatar account={account} size="lg" />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-1.5 text-sm text-foreground">
            <ProviderMark account={account} />
            <span className="truncate">{account.email}</span>
            {connection ? (
              <ServiceIcons
                services={connection.resources.map((r) => ({
                  label: RESOURCE_NAMES[r.kind],
                  Icon: SERVICE_ICONS[r.kind],
                  on: isOn(r.kind),
                }))}
              />
            ) : null}
          </span>
          <span className="flex min-w-0 items-center gap-1.5 text-body leading-[18px] text-muted-foreground">
            {grantsService(account, "mail") ? (
              <StatusText status={status} className="shrink-0" />
            ) : (
              <SignInState account={account} />
            )}
            {needsPermission ? (
              <>
                <span aria-hidden>·</span>
                <span className="shrink-0 text-foreground">Needs permission</span>
              </>
            ) : null}
          </span>
        </span>
        <ChevronRightIcon className="size-4 text-muted-foreground" />
      </span>
    </div>
  );
}

function AccountPage({ account }: { account: MailAccount }) {
  const removeAccount = useRemoveAccount();
  const navigate = useNavigate();
  const sync = useSyncStatusOnly(account.id);
  const status = accountStatus(account, sync.data);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const syncNow = () => {
    setSyncing(true);
    void mailApi
      .syncAccount(account.id)
      .catch(() => {})
      .finally(() => setTimeout(() => setSyncing(false), 700));
  };
  return (
    <SettingsPageContainer className="space-y-8">
      <div className="space-y-5 px-[17px]">
        <BackToAccounts />
        <header className="flex items-center gap-4">
          <AccountAvatar account={account} size="lg" />
          <div className="min-w-0 flex-1">
            <h1
              data-slot="settings-page-title"
              className="flex items-center gap-2 text-2xl font-medium leading-7 tracking-[-0.01em] text-foreground"
            >
              <ProviderMark account={account} />
              <span className="truncate">{account.email}</span>
            </h1>
            <p className="mt-0.5 text-sm text-muted-foreground">
              Your {mailServerName(account)} sign-in, and what Otter uses from it.
            </p>
          </div>
        </header>
      </div>
      <SettingsSection title="Sign-in">
        <SettingsRow
          id={searchableSetting("mailbox-status").id}
          title="Status"
          description={
            grantsService(account, "mail") ? (
              <StatusText status={status} />
            ) : (
              <SignInState account={account} />
            )
          }
          control={
            needsSignIn(account, sync.data) && signsInWithPassword(account) ? (
              <ImapPasswordForm account={account} />
            ) : needsSignIn(account, sync.data) ? (
              <SignInAgainButton account={account} label="Sign in" />
            ) : (
              <div className="flex items-center gap-2">
                {/* Failing for another reason: signing in again is still worth a try. */}
                {sync.data?.error && !signsInWithPassword(account) ? (
                  <SignInAgainButton account={account} label="Sign in again" />
                ) : null}
                {grantsService(account, "mail") ? (
                  <Button size="sm" disabled={syncing || sync.data?.syncing} onClick={syncNow}>
                    <RotateCwIcon
                      className={cn("size-3.5", (syncing || sync.data?.syncing) && "animate-spin")}
                    />
                    Sync now
                  </Button>
                ) : null}
              </div>
            )
          }
        />
      </SettingsSection>

      <AccountServices account={account} />
      {grantsService(account, "mail") ? (
        <>
          <MailboxEditor account={account} />
          <IPhoneNotifications account={account} />
        </>
      ) : null}

      <SettingsSection title="Remove">
        <SettingsRow
          {...searchableSetting("remove-mailbox")}
          description={`Stops syncing and deletes the local copy. Nothing is deleted from ${mailServerName(account)}.`}
          control={
            <Button size="sm" variant="destructive" onClick={() => setConfirmRemove(true)}>
              Remove…
            </Button>
          }
        />
      </SettingsSection>

      <Dialog
        open={confirmRemove}
        onOpenChange={setConfirmRemove}
        title={`Remove ${account.email}?`}
        confirmLabel={removeAccount.isPending ? "Removing…" : "Remove account"}
        confirmVariant="primary"
        onConfirm={() => {
          console.log("[Settings:removeAccount]", { accountId: account.id });
          void removeAccount.mutateAsync(account.id).then(() => {
            setConfirmRemove(false);
            void navigate({ to: "/settings/$pane", params: { pane: "accounts" } });
          });
        }}
      >
        <Text variant="small">
          Otter stops syncing {account.email} and deletes its local copy. Nothing is deleted from{" "}
          {mailServerName(account)}. You can add the account again any time.
        </Text>
      </Dialog>
    </SettingsPageContainer>
  );
}

function AccountServices({ account }: { account: MailAccount }) {
  const connection = useConnections().data?.find((c) => c.id === account.id);
  const { isOn, set } = useServices(account);
  const signIn = useAddAccount(signInProvider(account));
  if (!connection) return null;
  // Its sign-in wasn't granted it: sign in again, asking for it beside what it has.
  const allow = (kind: ResourceKind) => {
    const services = ACCOUNT_SERVICES.filter(
      (s) => s === kind || connection.resources.some((r) => r.kind === s && r.granted),
    );
    void signIn.mutateAsync({ email: account.email, services }).then(
      (signedIn) => {
        // Consent may leave it unticked, or another account may have been chosen.
        if (signedIn?.id === account.id && grantsService(signedIn, kind)) set(kind, true);
      },
      (err: unknown) =>
        toast.error(`Couldn't sign in to ${account.email}`, {
          description: err instanceof Error ? err.message : String(err),
        }),
    );
  };
  // IMAP gives no access to allow, and a signed-out sign-in is asked to sign in above.
  const asks = connection.provider !== "imap" && connection.signedIn;
  return (
    <SettingsSection
      {...searchableSetting("account-services")}
      description={`What Otter uses from ${account.email}, on every device.`}
    >
      {connection.resources.map((resource) => {
        const on = isOn(resource.kind);
        const needs = asks && on ? resource.needs : [];
        const [first] = needs;
        return (
          <SettingsRow
            key={resource.kind}
            title={RESOURCE_NAMES[resource.kind]}
            description={
              !resource.granted
                ? `Not allowed: turning it on asks ${signInName(account)} to allow it.`
                : !on
                  ? "Turned off: not synced or shown."
                  : first
                    ? needs.map((need) => need.consequence).join(". ")
                    : RESOURCE_USES[resource.kind]
            }
            control={
              <div className="flex items-center gap-3">
                {first ? (
                  <AllowAccessButton account={account} label={first.allow} className="h-7" />
                ) : null}
                <Switch
                  checked={on}
                  disabled={signIn.isPending}
                  onCheckedChange={(next) =>
                    next && !resource.granted ? allow(resource.kind) : set(resource.kind, next)
                  }
                  aria-label={`Use ${account.email}'s ${RESOURCE_NAMES[resource.kind].toLowerCase()}`}
                />
              </div>
            }
          />
        );
      })}
    </SettingsSection>
  );
}

function IPhoneNotifications({ account }: { account: MailAccount }) {
  const otter = useOtterAccount();
  const [busy, setBusy] = useState(false);
  const [confirmImap, setConfirmImap] = useState(false);
  const connections = useQuery({
    queryKey: ["notification-connections", otter?.user?.email],
    queryFn: mailApi.notificationConnections,
    enabled: Boolean(otter?.user),
    refetchInterval: otter?.user ? 5000 : false,
  });
  const provider = account.provider ?? "gmail";
  const connection = connections.data?.connections.find(
    (c) => c.email === account.email.toLowerCase(),
  );
  if (!otter?.user || account.signedOut || !connections.data?.providers[provider]) return null;
  const connect = async () => {
    setBusy(true);
    setConfirmImap(false);
    try {
      const result = await mailApi.connectNotifications(account.id);
      if ("url" in result) await window.desktopBridge.openExternal(result.url);
      await connections.refetch();
    } catch (error) {
      toast.error("Couldn't connect notifications", {
        description: error instanceof Error ? error.message : "Try again.",
      });
    } finally {
      setBusy(false);
    }
  };
  const disconnect = async () => {
    setBusy(true);
    try {
      await mailApi.disconnectNotifications(account.id);
      await connections.refetch();
    } catch {
      toast.error("Couldn't disconnect notifications", {
        description: "Check your connection and try again.",
      });
    } finally {
      setBusy(false);
    }
  };
  const description =
    connection?.status === "ready"
      ? "Connected. Alerts are sent only for confirmed new mail."
      : connection?.status === "retry"
        ? "Connection interrupted. Otter is retrying."
        : connection?.status === "reauthorize"
          ? "Authorization expired. Reconnect to resume alerts."
          : connection?.status === "connecting"
            ? "Checking the connection…"
            : "Receive verified new-mail alerts on your iPhone while the app is closed.";
  return (
    <SettingsSection title="iPhone notifications">
      <SettingsRow
        title="Background notifications"
        description={description}
        control={
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => {
              if (connection?.status === "ready") void disconnect();
              else if (provider === "imap") setConfirmImap(true);
              else void connect();
            }}
          >
            {busy ? "Connecting…" : connection?.status === "ready" ? "Disconnect" : "Connect"}
          </Button>
        }
      />
      {connection && connection.status !== "ready" ? (
        <div className="px-4 pb-3">
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void disconnect()}>
            Disconnect
          </Button>
        </div>
      ) : null}
      {provider !== "imap" ? (
        <p className="px-4 pb-3 text-xs text-muted-foreground">
          Google or Microsoft will ask for limited access to identify new mail. Message bodies and
          previews continue to load directly on your iPhone.
        </p>
      ) : null}
      {confirmImap ? (
        <div className="px-4 pb-4 text-sm">
          <p>
            Enable IMAP background notifications? Otter will securely store this mailbox’s password
            and connect to its IMAP server to check for new mail. The password permits mailbox
            access; Otter’s watcher reads only metadata needed to identify new mail.
          </p>
          <div className="mt-3 flex gap-2">
            <Button size="sm" variant="primary" onClick={() => void connect()}>
              Enable notifications
            </Button>
            <Button size="sm" variant="outline" onClick={() => setConfirmImap(false)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : null}
    </SettingsSection>
  );
}
