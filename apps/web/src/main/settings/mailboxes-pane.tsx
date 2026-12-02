import { useEffect, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useLatest } from "@otter/client/use-latest";
import { track } from "@otter/client/usage";
import { useQuery } from "@tanstack/react-query";
import { Popover, PopoverPopup, PopoverTrigger } from "@otter/ui/components/popover";
import { CheckIcon, ChevronRightIcon, GripVerticalIcon } from "lucide-react";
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
  useAliasMailInParent,
  useCustomMailboxes,
  useMailboxArrangement,
  type MailboxArrangement,
  type MailboxTab,
} from "../mailboxes";
import type { AliasMailbox } from "@otter/contracts";
import {
  aliasMailboxId,
  aliasMailboxLook,
  aliasMailboxesOf,
  withAliasMailbox,
  type AliasMailboxEntry,
} from "@otter/client/mail/alias-mailboxes";
import {
  customMailboxLook,
  memberName,
  newCustomMailboxId,
  type CustomMailbox,
} from "@otter/client/mail/custom-mailboxes";
import { mailApi } from "@otter/client/mail/api";
import { toast } from "@otter/ui/components/toast";
import { useAccounts, useAddAccount, useUpdateAccount } from "@otter/client/mail/hooks";
import { RichTextArea, type RichTextRef } from "../mail/rich-text";
import { capabilitiesOf, mailServerName } from "@otter/client/mail/capabilities";
import {
  ACCOUNT_COLOR_PALETTE,
  getAccountColor,
  getAccountDisplayName,
} from "@otter/client/mail/account-style";
import type { MailAccount } from "@otter/client/mail/types";
import { StatusText, accountStatus } from "../mail/sync-health";
import { setSidebarLayout, useSidebarLayout, type MailboxesShown } from "../mail/sidebar-layout";
import { searchableSetting } from "./settings-search";
import { MailboxPictureRow } from "./mailbox-picture";
import { AccountAvatar, SignInButton, useSyncStatusOnly } from "./connections-pane";
import { keyboardOnlyFocus } from "@otter/ui/components/dropdown-menu";
import { Button, IconButton } from "@otter/ui/components/button";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { cn } from "@otter/ui/lib/utils";
import {
  SettingsGroup,
  SettingsPageContainer,
  SettingsResetButton,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
} from "@otter/ui/components/settings";
import { DraftInput, Input } from "@otter/ui/components/input";

function ColorPicker({
  color,
  label,
  onPick,
}: {
  color: string;
  label: string;
  onPick: (color: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <HintTooltip label="Color">
        <PopoverTrigger render={<IconButton label={label} />}>
          <span
            className="size-3.5 rounded-full ring-1 ring-inset ring-black/10"
            style={{ backgroundColor: color }}
          />
        </PopoverTrigger>
      </HintTooltip>
      <PopoverPopup
        align="end"
        sideOffset={6}
        padding="none"
        finalFocus={keyboardOnlyFocus}
        className="rounded-xl before:rounded-[calc(var(--radius-xl)-1px)]"
      >
        <div className="grid grid-cols-5 gap-1.5 p-2.5">
          {ACCOUNT_COLOR_PALETTE.map((swatch) => {
            const picked = swatch.toLowerCase() === color.toLowerCase();
            return (
              <button
                key={swatch}
                type="button"
                aria-label={`Use ${swatch}`}
                onClick={() => {
                  onPick(swatch);
                  setOpen(false);
                }}
                className="flex size-6 cursor-pointer items-center justify-center rounded-full outline-none ring-offset-2 ring-offset-popover transition-transform hover:scale-110 focus-visible:ring-2 focus-visible:ring-focus-ring"
                style={{ backgroundColor: swatch }}
              >
                {picked ? <CheckIcon className="size-3.5 text-white" strokeWidth={3} /> : null}
              </button>
            );
          })}
        </div>
      </PopoverPopup>
    </Popover>
  );
}

function editedSignature(editor: RichTextRef): string {
  const html = editor.getHTML();
  return editor.getText().trim() || /<img\b/i.test(html) ? html : "";
}

export function MailboxesPane({ item }: { item?: string }) {
  const navigate = useNavigate();
  const accountsQuery = useAccounts();
  const accounts = accountsQuery.data ?? [];
  const arrangement = useMailboxArrangement();
  const customs = useCustomMailboxes();
  const tabs = arrangeMailboxes(accounts, arrangement, customs);
  const select = (id: string, replace = false) =>
    void navigate({
      to: "/settings/$pane/$item",
      params: { pane: "mailboxes", item: id },
      replace,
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
  const selectForEffect = useLatest(select);
  useEffect(() => {
    if (item !== "new" || created.current) return;
    created.current = true;
    selectForEffect.current(createForEffect.current(), true);
  }, [item, createForEffect, selectForEffect]);
  useEffect(() => void mailApi.refreshSignatures().catch(() => {}), []);

  const current = tabs.find((tab) => tab.id === item) ?? tabs[0];
  return (
    <SettingsPageContainer
      searchId={searchableSetting("mailboxes").id}
      title="Mailboxes"
      description="What the sidebar shows, in its order: drag one to move it. A mailbox turned off is hidden, and an account's stops syncing, on every device."
      action={<SignInButton label="Add mailbox" onCustom={() => select(createCustom())} />}
    >
      {current ? (
        <>
          <MailboxList
            tabs={tabs}
            arrangement={arrangement}
            customs={customs}
            accounts={accounts}
            selectedId={current.id}
            onSelect={(id) => select(id, true)}
          />
          <SettingsSection title="Sidebar">
            <SidebarMailboxesRow />
          </SettingsSection>
          {current.custom ? (
            <CustomMailboxEditor
              key={current.id}
              mailbox={current.custom}
              accounts={accounts}
              onDeleted={() =>
                void navigate({ to: "/settings/$pane", params: { pane: "mailboxes" } })
              }
            />
          ) : current.alias ? (
            <AliasMailboxEditor
              key={current.id}
              entry={current.alias}
              onStop={() => select(current.account.id, true)}
            />
          ) : (
            <MailboxEditor key={current.id} account={current.account} />
          )}
        </>
      ) : (
        <SettingsGroup>
          <SettingsRow
            title={accountsQuery.isLoading ? "Loading mailboxes…" : "No mailboxes yet"}
            description="Add a Google or Microsoft account, or any mailbox that works with IMAP, to start syncing mail."
          />
        </SettingsGroup>
      )}
    </SettingsPageContainer>
  );
}

const MAILBOXES_SHOWN: { value: MailboxesShown; label: string }[] = [
  { value: "one", label: "One at a time" },
  { value: "all", label: "All together" },
];

function SidebarMailboxesRow() {
  const layout = useSidebarLayout();
  const setMailboxes = (mailboxes: MailboxesShown) => setSidebarLayout({ ...layout, mailboxes });
  return (
    <SettingsRow
      {...searchableSetting("sidebar-mailboxes")}
      description="With two or more: one at a time, with a menu to switch, or all together, each with its folders."
      control={
        <SettingsSelect
          ariaLabel="Mailboxes in the sidebar"
          value={layout.mailboxes}
          onValueChange={(value) => setMailboxes(value as MailboxesShown)}
          options={MAILBOXES_SHOWN}
        />
      }
      resetAction={
        layout.mailboxes !== "one" ? (
          <SettingsResetButton
            label="mailboxes in the sidebar"
            onClick={() => setMailboxes("one")}
          />
        ) : null
      }
    />
  );
}

/** Every mailbox in the sidebar's order, dragged into another, each turned on or off. */
function MailboxList({
  tabs,
  arrangement,
  customs,
  accounts,
  selectedId,
  onSelect,
}: {
  tabs: MailboxTab[];
  arrangement: MailboxArrangement;
  customs: CustomMailbox[];
  accounts: MailAccount[];
  selectedId: string;
  onSelect: (id: string) => void;
}) {
  const [dragged, setDragged] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ id: string; after: boolean } | null>(null);
  const isOn = (key: string) => !arrangement.off.includes(key);
  const onAccounts = accounts.filter((a) => isOn(a.email));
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
    <SettingsGroup>
      {tabs.map((tab) => {
        const key = arrangementKey(tab);
        const parentOn = !tab.alias || isOn(tab.account.email);
        const on = isOn(key) && parentOn;
        const lastOn = !tab.custom && !tab.alias && on && onAccounts.length === 1;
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
              "group relative flex min-h-[60px] items-center gap-3 py-2.5 pr-4 pl-2",
              tab.id === selectedId ? "bg-foreground/[0.04]" : "hover:bg-foreground/[0.03]",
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
              onClick={() => onSelect(tab.id)}
              aria-label={`Select ${tabName(tab)}`}
              aria-pressed={tab.id === selectedId}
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
                  : lastOn
                    ? "Keep at least one mailbox on"
                    : on
                      ? "Turn off"
                      : "Turn on"
              }
            >
              <span className="relative z-10 flex">
                <Switch
                  checked={on}
                  disabled={lastOn || !parentOn}
                  onCheckedChange={(next) => toggle(key, next)}
                  aria-label={`${tabName(tab)} on`}
                />
              </span>
            </HintTooltip>
          </div>
        );
      })}
    </SettingsGroup>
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

function MailboxEditor({ account }: { account: MailAccount }) {
  const navigate = useNavigate();
  const updateAccount = useUpdateAccount();
  const signIn = useAddAccount();
  const displayName = getAccountDisplayName(account);
  const capabilities = capabilitiesOf(account);
  const signatureRef = useRef<RichTextRef>(null);
  const [shown, setShown] = useState(account.signature ?? "");
  const loadedRef = useRef<string | null>(null);
  useEffect(() => {
    loadedRef.current = signatureRef.current ? editedSignature(signatureRef.current) : null;
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Re-run this DOM/reset lifecycle when its explicit trigger changes, even when the callback reads refs.
  }, [shown]);
  useEffect(() => {
    const next = account.signature ?? "";
    const editor = signatureRef.current;
    if (next === shown) return;
    if (!editor || editedSignature(editor) === loadedRef.current) setShown(next);
  }, [account.signature, shown]);

  const saveSignature = () => {
    const editor = signatureRef.current;
    if (!editor) return;
    const html = editedSignature(editor);
    if (html === loadedRef.current) return;
    console.log("[Settings:updateSignature]", { accountId: account.id });
    void updateAccount.mutateAsync({ accountId: account.id, signature: html }).then(
      (saved) => {
        setShown(saved.signature ?? "");
        if (saved.signatureInGmail === false) {
          toast.info("Signature saved in Otter, not in Gmail", {
            description: `Sign in to ${account.email} again to let Otter save it in Gmail too.`,
            action: {
              label: "Sign in",
              onClick: () => void signIn.mutateAsync(account.email).catch(() => {}),
            },
          });
          return;
        }
        toast.success(
          capabilities.serverSignatures ? "Signature saved in Gmail" : "Signature saved",
        );
      },
      (err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        toast.error("Couldn't save the signature", { description: message });
      },
    );
  };

  return (
    <>
      <SettingsSection
        title={displayName}
        icon={<AccountAvatar account={account} />}
        headerAction={<span className="text-xs text-muted-foreground">{account.email}</span>}
      >
        <SettingsRow
          {...searchableSetting("mailbox-display-name")}
          resetAction={
            account.displayName ? (
              <SettingsResetButton
                label="mailbox display name"
                onClick={() =>
                  void updateAccount.mutateAsync({ accountId: account.id, displayName: "" })
                }
              />
            ) : null
          }
          description="Shown in the sidebar and account switcher. Only used in Otter."
          control={
            <DraftInput
              value={displayName}
              onCommit={(name) => {
                if (!name) return;
                console.log("[Settings:renameAccount]", { accountId: account.id, name });
                void updateAccount.mutateAsync({ accountId: account.id, displayName: name });
              }}
              aria-label={`Display name for ${account.email}`}
              className="@min-[32rem]/settings-row:w-56"
            />
          }
        />
        <SettingsRow
          id={searchableSetting("mailbox-color").id}
          resetAction={
            getAccountColor(account) !== getAccountColor({ id: account.id }) ? (
              <SettingsResetButton
                label="mailbox color"
                onClick={() =>
                  void updateAccount.mutateAsync({
                    accountId: account.id,
                    color: "",
                  })
                }
              />
            ) : null
          }
          title="Color"
          description="Marks this mailbox's mail in custom mailboxes."
          control={
            <ColorPicker
              color={getAccountColor(account)}
              label={`Color for ${account.email}`}
              onPick={(swatch) =>
                void updateAccount.mutateAsync({ accountId: account.id, color: swatch })
              }
            />
          }
        />
        <MailboxPictureRow account={account} />
        <SettingsRow
          title="Connection"
          description={`Signed in with your ${mailServerName(account)} account: its status, access and removal.`}
          control={
            <Button
              size="sm"
              onClick={() =>
                void navigate({
                  to: "/settings/$pane/$item",
                  params: { pane: "accounts", item: account.id },
                })
              }
            >
              Open
              <ChevronRightIcon className="size-3.5" />
            </Button>
          }
        />
      </SettingsSection>

      <SettingsSection
        {...searchableSetting("signature")}
        description={
          capabilities.serverSignatures
            ? "Added to new messages, replies and forwards from this account. Saved in Gmail, so it's the same there and on every device."
            : "Added to new messages, replies and forwards from this account, on every device with your Otter account."
        }
        headerAction={
          <Button size="sm" variant="primary" onClick={saveSignature}>
            Save signature
          </Button>
        }
      >
        <RichTextArea
          key={shown}
          ref={signatureRef}
          placeholder="Your signature…"
          ariaLabel={`Signature for ${account.email}`}
          minHeightClass="min-h-[96px]"
          initialHTML={shown}
        />
      </SettingsSection>

      {capabilities.sendAs === "device" || account.sendAs?.length ? (
        <SendAsSection account={account} />
      ) : null}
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

function SendAsSection({ account }: { account: MailAccount }) {
  const updateAccount = useUpdateAccount();
  const [adding, setAdding] = useState("");
  const editable = capabilitiesOf(account).sendAs === "device";
  const addresses = account.sendAs ?? [];
  const mailboxes = useAccounts().data ?? [];
  const aliasMailboxes = aliasMailboxesOf(account, mailboxes);
  const ownMailboxes = new Set(aliasMailboxes.map((a) => a.id));
  const [aliasMailInParent, setAliasMailInParent] = useAliasMailInParent(account);
  const name = getAccountDisplayName(account);
  const suggested = useQuery({
    queryKey: ["send-as-suggestions", account.id, addresses.join()],
    queryFn: () => mailApi.suggestSendAs(account.id),
    enabled: editable,
  }).data;

  const save = (sendAs: string[]) => {
    console.log("[Settings:updateSendAs]", { accountId: account.id, count: sendAs.length });
    return updateAccount.mutateAsync({ accountId: account.id, sendAs }).catch((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      toast.error("Couldn't save the addresses", { description: message });
      throw err;
    });
  };
  const add = (address = adding.trim()) => {
    if (!address) return;
    void save([...addresses, address]).then(
      () => setAdding(""),
      () => {},
    );
  };
  const ownMailboxSwitch = (address: string, id?: string) =>
    !editable ||
    mailboxes.some((a) => aliasMailboxId(a.email) === aliasMailboxId(address)) ? null : (
      <label id={id} className="flex items-center gap-2 text-xs text-muted-foreground">
        Own mailbox
        <Switch
          checked={ownMailboxes.has(aliasMailboxId(address))}
          aria-label={`${address} has its own mailbox`}
          onCheckedChange={(on) => {
            console.log("[Settings:ownMailbox]", { accountId: account.id, on });
            if (on) track("alias_mailbox_created");
            void updateAccount
              .mutateAsync({
                accountId: account.id,
                ...(addresses.includes(address) ? {} : { sendAs: [...addresses, address] }),
                aliasMailboxes: withAliasMailbox(account, address, on ? {} : null),
              })
              .catch((err: unknown) => {
                const message = err instanceof Error ? err.message : String(err);
                toast.error("Couldn't change its mailbox", { description: message });
              });
          }}
        />
      </label>
    );

  return (
    <SettingsSection
      {...searchableSetting("send-as")}
      description={
        editable
          ? `Other addresses ${mailServerName(account)} lets you send from, like an alias or your own domain's. Offered in From, and replies go from the address the mail was sent to.`
          : "From Gmail's “Send mail as” settings. Offered in From, and replies go from the address the mail was sent to."
      }
    >
      <SettingsRow title={account.email} description="This mailbox's own address" />
      {addresses.map((address, i) => (
        <SettingsRow
          key={address}
          title={address}
          control={
            editable ? (
              <div className="flex items-center gap-4">
                {ownMailboxSwitch(
                  address,
                  i === 0 ? searchableSetting("own-mailbox").id : undefined,
                )}
                <Button
                  size="sm"
                  onClick={() => void save(addresses.filter((a) => a !== address)).catch(() => {})}
                >
                  Remove
                </Button>
              </div>
            ) : null
          }
        />
      ))}
      {aliasMailboxes.length > 0 ? (
        <SettingsRow
          {...searchableSetting("alias-mail-in-parent")}
          title={`Their mail in ${name} too`}
          description={`Mail for ${new Intl.ListFormat("en-GB").format(aliasMailboxes.map((a) => a.name))} also shows in ${name}'s tab. Off, ${name} shows only the rest.`}
          control={
            <Switch
              checked={aliasMailInParent}
              onCheckedChange={setAliasMailInParent}
              aria-label={`Mail of ${name}'s own mailboxes in ${name} too`}
            />
          }
        />
      ) : null}
      {editable
        ? suggested?.map((address) => (
            <SettingsRow
              key={address}
              title={address}
              description="Found in your mail"
              control={
                <div className="flex items-center gap-4">
                  {ownMailboxSwitch(address)}
                  <Button size="sm" disabled={updateAccount.isPending} onClick={() => add(address)}>
                    Add
                  </Button>
                </div>
              }
            />
          ))
        : null}
      {editable ? (
        <SettingsRow
          title="Add an address"
          control={
            <div className="flex items-center gap-2">
              <Input
                type="email"
                value={adding}
                placeholder="you@yourdomain.com"
                aria-label={`Another address ${account.email} sends from`}
                onChange={(e) => setAdding(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") add();
                }}
                className="@min-[32rem]/settings-row:w-56"
              />
              <Button
                size="sm"
                disabled={!adding.trim() || updateAccount.isPending}
                onClick={() => add()}
              >
                Add
              </Button>
            </div>
          }
        />
      ) : null}
    </SettingsSection>
  );
}

function AliasMailboxEditor({ entry, onStop }: { entry: AliasMailboxEntry; onStop: () => void }) {
  const updateAccount = useUpdateAccount();
  const { parent, alias } = entry;
  const parentName = getAccountDisplayName(parent);
  const signatureRef = useRef<RichTextRef>(null);
  const save = (patch: Partial<AliasMailbox> | null, done?: string) =>
    updateAccount
      .mutateAsync({
        accountId: parent.id,
        aliasMailboxes: withAliasMailbox(parent, alias.address, patch),
      })
      .then(
        () => {
          if (done) toast.success(done);
        },
        (err: unknown) => {
          const message = err instanceof Error ? err.message : String(err);
          toast.error("Couldn't save the change", { description: message });
        },
      );
  const saveSignature = () => {
    const editor = signatureRef.current;
    if (!editor) return;
    console.log("[Settings:aliasSignature]", { accountId: parent.id });
    void save({ signature: editedSignature(editor) }, "Signature saved");
  };
  const defaultColor = getAccountColor({ id: entry.id });
  return (
    <>
      <SettingsSection
        {...searchableSetting("alias-mailbox")}
        title={entry.name}
        icon={<AccountAvatar account={aliasMailboxLook(entry)} />}
        headerAction={<span className="text-xs text-muted-foreground">{alias.address}</span>}
      >
        <SettingsRow
          title="Display name"
          resetAction={
            alias.name ? (
              <SettingsResetButton label="display name" onClick={() => void save({ name: "" })} />
            ) : null
          }
          description="Shown in the sidebar and in notifications of its mail."
          control={
            <DraftInput
              value={entry.name}
              onCommit={(name) => {
                if (!name) return;
                console.log("[Settings:renameAliasMailbox]", { accountId: parent.id });
                void save({ name });
              }}
              aria-label={`Display name for ${alias.address}`}
              className="@min-[32rem]/settings-row:w-56"
            />
          }
        />
        <SettingsRow
          title="Color"
          resetAction={
            entry.color !== defaultColor ? (
              <SettingsResetButton label="color" onClick={() => void save({ color: "" })} />
            ) : null
          }
          description="Its tab's, and the app's while it's open."
          control={
            <ColorPicker
              color={entry.color}
              label={`Color for ${alias.address}`}
              onPick={(color) => void save({ color })}
            />
          }
        />
        <MailboxPictureRow account={aliasMailboxLook(entry)} alias={entry} />
        <SettingsRow
          title="Own mailbox"
          description={`Its mail stays in ${parentName}. Off, it's one of the addresses ${parentName} sends from.`}
          control={
            <Switch
              checked
              aria-label={`${alias.address} has its own mailbox`}
              onCheckedChange={() => {
                console.log("[Settings:ownMailbox]", { accountId: parent.id, on: false });
                void save(null).then(onStop);
              }}
            />
          }
        />
      </SettingsSection>
      <SettingsSection
        title="Signature"
        description={`Added to new messages, replies and forwards from ${alias.address}. Without one, ${parentName}'s is.`}
        headerAction={
          <Button size="sm" variant="primary" onClick={saveSignature}>
            Save signature
          </Button>
        }
      >
        <RichTextArea
          ref={signatureRef}
          placeholder={`${parentName}'s signature…`}
          ariaLabel={`Signature for ${alias.address}`}
          minHeightClass="min-h-[96px]"
          initialHTML={alias.signature ?? ""}
        />
      </SettingsSection>
    </>
  );
}
