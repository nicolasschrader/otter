import { useEffect, useState, type ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Avatar, AvatarFallback, AvatarImage } from "@otter/ui/components/avatar";
import { Dialog } from "@otter/ui/components/dialog";
import { Text } from "@otter/ui/components/text";
import { ArrowLeftIcon, ChevronRightIcon, PlusIcon, RotateCwIcon } from "lucide-react";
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
  ConnectionExtensionPage,
  ConnectionExtensionsSection,
  connectionExtensions,
} from "../extensions/extensions-pane";
import { ProviderMark } from "../mail/provider-mark";
import {
  mailServerName,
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
import { StatusText, accountStatus, needsSignIn } from "../mail/sync-health";
import { searchableSetting } from "./settings-search";
import { DropdownMenuItem } from "@otter/ui/components/dropdown-menu";
import { Button } from "@otter/ui/components/button";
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

/** Signs in to `email` again, or (without one) adds a mailbox from a menu of providers. */
export function SignInButton({
  email,
  provider = "gmail",
  label,
  services,
  onCustom,
}: {
  email?: string;
  provider?: "gmail" | "outlook";
  label: string;
  services?: ReactNode;
  onCustom?: () => void;
}) {
  const signIn = useAddAccount(provider);
  if (signIn.isPending) {
    return (
      <Button size="sm" onClick={() => void mailApi.cancelAddAccount()}>
        Cancel sign-in
      </Button>
    );
  }
  const google = () =>
    void signIn.mutateAsync(email).catch((err: unknown) => {
      toast.error(email ? `Couldn't sign in to ${email}` : "Couldn't add the account", {
        description: err instanceof Error ? err.message : String(err),
      });
    });
  if (email) {
    return (
      <Button size="sm" variant="primary" onClick={google}>
        {label}
      </Button>
    );
  }
  return (
    <AddMailboxMenu onGmail={google} align="end" services={services} onCustom={onCustom}>
      <Button size="sm" variant="outline">
        <PlusIcon className="size-3.5" />
        {label}
      </Button>
    </AddMailboxMenu>
  );
}

const RESOURCE_NAMES = { mail: "Mail", calendar: "Calendar" } as const;

/** Settings found by search that are an account's: they open the first account's page. */
const ACCOUNT_SETTINGS = new Set(
  (["mailbox-status", "mailbox-access", "remove-mailbox"] as const).map(
    (id) => searchableSetting(id).id,
  ),
);

export function ConnectionsPane({ item, target }: { item?: string; target?: string }) {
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
  if (account) return <AccountPage key={account.id} account={account} />;
  if (item) return <ConnectionExtensionPage id={item} />;
  return <ConnectionsHub />;
}

function ConnectionsHub() {
  const navigate = useNavigate();
  const accountsQuery = useAccounts();
  const accounts = accountsQuery.data ?? [];
  const open = (item: string) =>
    void navigate({ to: "/settings/$pane/$item", params: { pane: "accounts", item } });
  return (
    <SettingsPageContainer
      searchId={searchableSetting("connections").id}
      title="Connections"
      description="The accounts you've signed in to and what each gives Otter. How their mail shows is in Mailboxes."
      action={
        <SignInButton
          label="Add account"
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
      <SettingsGroup>
        {accounts.length > 0 ? (
          accounts.map((account) => (
            <AccountRow key={account.id} account={account} onOpen={() => open(account.id)} />
          ))
        ) : (
          <SettingsRow
            title={accountsQuery.isLoading ? "Loading accounts…" : "No accounts yet"}
            description="Add a Google or Microsoft account, or any mailbox that works with IMAP, to start syncing mail."
          />
        )}
      </SettingsGroup>
      <ConnectionExtensionsSection />
    </SettingsPageContainer>
  );
}

function AccountRow({ account, onOpen }: { account: MailAccount; onOpen: () => void }) {
  const sync = useSyncStatusOnly(account.id);
  const status = accountStatus(account, sync.data);
  const connection = useConnections().data?.find((c) => c.id === account.id);
  const needsPermission = needsOf(connection ? [connection] : undefined, account.id).length > 0;
  const provides = connection?.resources.map((r) => RESOURCE_NAMES[r.kind]).join(" · ");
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
            {provides ? (
              <span className="shrink-0 text-xs text-muted-foreground">{provides}</span>
            ) : null}
          </span>
          <span className="flex min-w-0 items-center gap-1.5 text-body leading-[18px] text-muted-foreground">
            <StatusText status={status} className="shrink-0" />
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
        <Button
          size="sm"
          variant="ghost-muted"
          className="-ml-2.5"
          onClick={() => void navigate({ to: "/settings/$pane", params: { pane: "accounts" } })}
        >
          <ArrowLeftIcon />
          Connections
        </Button>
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
              Your {mailServerName(account)} sign-in, and what Otter may use from it.
            </p>
          </div>
        </header>
      </div>
      <SettingsSection title="Sign-in">
        <SettingsRow
          id={searchableSetting("mailbox-status").id}
          title="Status"
          description={<StatusText status={status} />}
          control={
            needsSignIn(account, sync.data) && signsInWithPassword(account) ? (
              <ImapPasswordForm account={account} />
            ) : needsSignIn(account, sync.data) ? (
              <SignInButton
                email={account.email}
                provider={signInProvider(account)}
                label="Sign in"
              />
            ) : (
              <div className="flex items-center gap-2">
                {/* Failing for another reason: signing in again is still worth a try. */}
                {sync.data?.error && !signsInWithPassword(account) ? (
                  <SignInButton
                    email={account.email}
                    provider={signInProvider(account)}
                    label="Sign in again"
                  />
                ) : null}
                <Button size="sm" disabled={syncing || sync.data?.syncing} onClick={syncNow}>
                  <RotateCwIcon
                    className={cn("size-3.5", (syncing || sync.data?.syncing) && "animate-spin")}
                  />
                  Sync now
                </Button>
              </div>
            )
          }
        />
      </SettingsSection>

      <AccountAccess account={account} />
      <IPhoneNotifications account={account} />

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

function AccountAccess({ account }: { account: MailAccount }) {
  const connection = useConnections().data?.find((c) => c.id === account.id);
  if (!connection || connection.provider === "imap" || !connection.signedIn) return null;
  return (
    <SettingsSection
      {...searchableSetting("mailbox-access")}
      description={`What Otter may use from your ${signInName(account)} sign-in.`}
    >
      {connection.resources.map((resource) => {
        const [first, ...more] = resource.needs;
        return (
          <SettingsRow
            key={resource.kind}
            title={RESOURCE_NAMES[resource.kind]}
            description={
              first ? [first, ...more].map((need) => need.consequence).join(". ") : "Allowed"
            }
            control={
              first ? (
                <AllowAccessButton account={account} label={first.allow} className="h-7" />
              ) : null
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
