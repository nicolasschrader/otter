import { Button, IconButton } from "@otter/ui/components/button";
import { Dialog } from "@otter/ui/components/dialog";
import { Field } from "@otter/ui/components/field";
import { DraftInput, Input } from "@otter/ui/components/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@otter/ui/components/select";
import { toast } from "@otter/ui/components/toast";
import { ToggleGroup, ToggleGroupItem } from "@otter/ui/components/toggle-group";
import { cn } from "@otter/ui/lib/utils";
import { ArchiveIcon, ArchiveRestoreIcon, PlusIcon } from "lucide-react";
import { useState } from "react";
import {
  accountingApi,
  type Account,
  type Category,
  type Entry,
  type Tab,
  type Workspace,
} from "../shared/api";
import { ACCOUNT_KINDS, TAB_KINDS, categoryTree } from "../shared/filters";
import { errorText, useCategories, useRefresh } from "../shared/hooks";
import { editableMoney, parseMoney } from "../shared/money";
import { close, useChange } from "./actions";

const CURRENCIES = ["EUR", "USD", "GBP", "CHF", "SEK", "NOK", "DKK", "PLN", "CAD", "AUD", "JPY"];

export function AccountDialog({ workspace, account }: { workspace: Workspace; account?: Account }) {
  const change = useChange(workspace.id);
  const [name, setName] = useState(account?.name ?? "");
  const [kind, setKind] = useState<Account["kind"]>(account?.kind ?? "bank");
  const [currency, setCurrency] = useState(account?.currency ?? workspace.currency);
  const [institution, setInstitution] = useState(account?.institution ?? "");
  const [number, setNumber] = useState(account?.number ?? "");
  const [opening, setOpening] = useState(
    account ? editableMoney(account.openingMinor, account.currency) : "",
  );
  const negative = account ? account.openingMinor < 0 : false;
  const [pending, setPending] = useState(false);
  const openingMinor = opening.trim() === "" ? 0 : parseMoney(opening, currency);
  const cash = kind === "cash";

  const save = async () => {
    if (openingMinor === null) return;
    setPending(true);
    const fields = {
      name: name.trim(),
      kind,
      institution: cash ? null : institution.trim() || null,
      number: cash ? null : number.trim() || null,
      openingMinor: negative && openingMinor > 0 ? -openingMinor : openingMinor,
    };
    const done = await (account
      ? change(() => accountingApi.updateAccount(workspace.id, account.id, fields), "Account saved")
      : change(
          () => accountingApi.createAccount(workspace.id, { ...fields, currency }),
          `Added ${fields.name}`,
        ));
    setPending(false);
    if (done) close();
  };

  return (
    <Dialog
      open
      title={account ? "Edit account" : "New account"}
      onOpenChange={(open) => !open && !pending && close()}
      confirmLabel={account ? "Save" : "Add account"}
      confirmDisabled={!name.trim() || openingMinor === null || pending}
      onConfirm={save}
      destructiveAction={
        account
          ? {
              label: account.archived ? "Restore" : "Archive",
              onClick: () =>
                void change(
                  () =>
                    accountingApi.updateAccount(workspace.id, account.id, {
                      archived: !account.archived,
                    }),
                  account.archived ? `Restored ${account.name}` : `Archived ${account.name}`,
                ).then((done) => done && close()),
            }
          : undefined
      }
    >
      <div className="flex flex-col gap-4">
        <Field label="Name">
          <Input
            autoFocus
            value={name}
            maxLength={120}
            placeholder={cash ? "Wallet" : "Main account"}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Kind">
            <Select
              value={kind}
              items={Object.entries(ACCOUNT_KINDS).map(([value, label]) => ({ value, label }))}
              onValueChange={(next) => next && setKind(next as Account["kind"])}
            >
              <SelectTrigger aria-label="Kind">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(ACCOUNT_KINDS).map(([value, label]) => (
                  <SelectItem key={value} value={value}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="Currency">
            <Select
              value={currency}
              disabled={Boolean(account)}
              onValueChange={(next) => next && setCurrency(next)}
            >
              <SelectTrigger aria-label="Currency">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {CURRENCIES.map((code) => (
                  <SelectItem key={code} value={code}>
                    {code}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        </div>
        {cash ? null : (
          <div className="grid grid-cols-2 gap-3">
            <Field label="Bank">
              <Input
                value={institution}
                maxLength={120}
                placeholder="N26"
                onChange={(e) => setInstitution(e.target.value)}
              />
            </Field>
            <Field label="IBAN or card number">
              <Input value={number} maxLength={64} onChange={(e) => setNumber(e.target.value)} />
            </Field>
          </div>
        )}
        <Field
          label="Opening balance"
          description="What it held before the first entry you import or add."
          error={openingMinor === null ? "Not an amount." : undefined}
        >
          <Input
            inputMode="decimal"
            placeholder="0.00"
            value={opening}
            className="tabular-nums"
            onChange={(e) => setOpening(e.target.value)}
          />
        </Field>
      </div>
    </Dialog>
  );
}

/** Someone the workspace settles up with: who, and what kind of owing it is. */
export function TabDialog({
  workspace,
  tab,
  entry,
}: {
  workspace: Workspace;
  tab?: Tab;
  entry?: Entry;
}) {
  const change = useChange(workspace.id);
  const [name, setName] = useState(tab?.name ?? "");
  const [kind, setKind] = useState<Tab["kind"]>(
    tab?.kind ?? (workspace.kind === "holding" ? "owner" : "reimbursement"),
  );
  const [pending, setPending] = useState(false);
  const save = async () => {
    setPending(true);
    const fields = { name: name.trim(), kind };
    const done = tab
      ? await change(() => accountingApi.updateTab(workspace.id, tab.id, fields), "Saved")
      : await change(async () => {
          const made = await accountingApi.createTab(workspace.id, fields);
          return entry
            ? accountingApi.annotate(workspace.id, [entry.id], { tabId: made.data.id })
            : made;
        }, `Added ${fields.name}`);
    setPending(false);
    if (done) close();
  };
  return (
    <Dialog
      open
      title={tab ? "Edit" : "Money owed"}
      description={
        tab
          ? undefined
          : "Someone you settle up with. Put entries on them, and Otter keeps what is owed, whichever way."
      }
      onOpenChange={(open) => !open && !pending && close()}
      confirmLabel={tab ? "Save" : "Add"}
      confirmDisabled={!name.trim() || pending}
      onConfirm={save}
      destructiveAction={
        tab
          ? {
              label: tab.archived ? "Restore" : "Archive",
              onClick: () =>
                void change(
                  () => accountingApi.updateTab(workspace.id, tab.id, { archived: !tab.archived }),
                  tab.archived ? `Restored ${tab.name}` : `Archived ${tab.name}`,
                ).then((done) => done && close()),
            }
          : undefined
      }
    >
      <div className="flex flex-col gap-4">
        <Field label="Who">
          <Input
            autoFocus
            value={name}
            maxLength={120}
            placeholder={kind === "owner" ? "Robin's current account" : "Acme"}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <Field label="What for" description={TAB_KINDS[kind].hint}>
          <Select
            value={kind}
            items={Object.entries(TAB_KINDS).map(([value, { label }]) => ({ value, label }))}
            onValueChange={(value) => value && setKind(value as Tab["kind"])}
          >
            <SelectTrigger aria-label="What for">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {Object.entries(TAB_KINDS).map(([value, { label }]) => (
                <SelectItem key={value} value={value}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      </div>
    </Dialog>
  );
}

export function WorkspaceDialog({
  workspace,
  onCreated,
}: {
  workspace?: Workspace;
  onCreated?: (id: string) => void;
}) {
  const refresh = useRefresh();
  const [name, setName] = useState(workspace?.name ?? "");
  const [kind, setKind] = useState<Workspace["kind"]>("personal");
  const [pending, setPending] = useState(false);
  const save = async () => {
    setPending(true);
    try {
      if (workspace) await accountingApi.renameWorkspace(workspace.id, name.trim());
      else onCreated?.((await accountingApi.createWorkspace({ name: name.trim(), kind })).id);
      await refresh();
      close();
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setPending(false);
    }
  };
  return (
    <Dialog
      open
      title={workspace ? "Rename workspace" : "New workspace"}
      description={
        workspace
          ? undefined
          : "A workspace has its own accounts, ledger, categories and exports. Nothing in it counts in another."
      }
      onOpenChange={(open) => !open && !pending && close()}
      confirmLabel={workspace ? "Rename" : "Create"}
      confirmDisabled={!name.trim() || pending}
      onConfirm={save}
    >
      <div className="flex flex-col gap-4">
        <Field label="Name">
          <Input
            autoFocus
            value={name}
            maxLength={120}
            placeholder={kind === "holding" ? "Holding" : "Flat"}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        {workspace ? null : (
          <Field
            label="For"
            description={
              kind === "holding"
                ? "A company's money: its categories are a company's, and it is never yours to spend."
                : "Your own money, or what you share with others."
            }
          >
            <ToggleGroup
              variant="segmented"
              value={[kind]}
              onValueChange={(value: string[]) =>
                value[0] && setKind(value[0] as Workspace["kind"])
              }
            >
              <ToggleGroupItem value="personal">Personal</ToggleGroupItem>
              <ToggleGroupItem value="holding">Holding</ToggleGroupItem>
            </ToggleGroup>
          </Field>
        )}
      </div>
    </Dialog>
  );
}

export function DeleteWorkspaceDialog({
  workspace,
  onDeleted,
}: {
  workspace: Workspace;
  onDeleted: () => void;
}) {
  const refresh = useRefresh();
  const [typed, setTyped] = useState("");
  const [pending, setPending] = useState(false);
  return (
    <Dialog
      open
      title={`Delete ${workspace.name}?`}
      description="Its accounts, every entry and their history are deleted for good, for everyone. Export the workspace first if you may need it."
      onOpenChange={(open) => !open && !pending && close()}
      confirmLabel="Delete workspace"
      confirmVariant="destructive"
      confirmDisabled={typed.trim() !== workspace.name || pending}
      onConfirm={async () => {
        setPending(true);
        try {
          await accountingApi.deleteWorkspace(workspace.id);
          onDeleted();
          await refresh();
          close();
        } catch (error) {
          toast.error(errorText(error));
        } finally {
          setPending(false);
        }
      }}
    >
      <Field label={`Type “${workspace.name}” to delete it`}>
        <Input autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} />
      </Field>
    </Dialog>
  );
}

export function CategoriesDialog({ workspace }: { workspace: Workspace }) {
  const categories = useCategories(workspace.id).data ?? [];
  const change = useChange(workspace.id);
  const writable = workspace.role !== "viewer";
  const [adding, setAdding] = useState<string | null | undefined>(undefined);
  const archived = categories.filter((c) => c.archived);
  const add = (name: string, parent: Category | null) => {
    setAdding(undefined);
    if (!name) return;
    void change(
      () =>
        accountingApi.createCategory(workspace.id, {
          name,
          kind: parent?.kind ?? "expense",
          parentId: parent?.id ?? null,
        }),
      `Added ${name}`,
    );
  };
  const row = (category: Category, child: boolean) => (
    <div key={category.id} className={cn("group flex h-8 items-center gap-1", child && "pl-5")}>
      <DraftInput
        size="sm"
        value={category.name}
        disabled={!writable}
        aria-label="Category name"
        className={cn(
          "border-transparent bg-transparent hover:border-border/70",
          !child && "font-medium",
        )}
        onCommit={(name) =>
          name &&
          void change(
            () => accountingApi.updateCategory(workspace.id, category.id, { name }),
            "Category renamed",
          )
        }
      />
      {writable ? (
        <IconButton
          label={category.archived ? "Restore" : "Archive"}
          className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
          onClick={() =>
            void change(
              () =>
                accountingApi.updateCategory(workspace.id, category.id, {
                  archived: !category.archived,
                }),
              category.archived ? `Restored ${category.name}` : `Archived ${category.name}`,
            )
          }
        >
          {category.archived ? <ArchiveRestoreIcon /> : <ArchiveIcon />}
        </IconButton>
      ) : null}
    </div>
  );
  const newRow = (parent: Category | null) => (
    <div className={cn("flex h-8 items-center", parent && "pl-5")}>
      <DraftInput
        autoFocus
        size="sm"
        value=""
        placeholder={parent ? `New in ${parent.name}` : "New category"}
        onCommit={(name) => add(name, parent)}
        onBlur={() => setAdding(undefined)}
      />
    </div>
  );
  return (
    <Dialog
      open
      size="large"
      title="Categories"
      description="Rename them, add your own, or archive what you don't use: an archived category stays on the entries that have it."
      onOpenChange={(open) => !open && close()}
    >
      <div className="-mx-1 flex max-h-[26rem] flex-col overflow-y-auto px-1">
        {categoryTree(categories).map((top) => (
          <div key={top.id} className="flex flex-col pb-1.5">
            <div className="flex items-center">
              <div className="min-w-0 flex-1">{row(top, false)}</div>
              {writable ? (
                <IconButton label={`Add to ${top.name}`} onClick={() => setAdding(top.id)}>
                  <PlusIcon />
                </IconButton>
              ) : null}
            </div>
            {top.children.map((child) => row(child, true))}
            {adding === top.id ? newRow(top) : null}
          </div>
        ))}
        {adding === null ? newRow(null) : null}
        {archived.length ? (
          <div className="flex flex-col border-t border-border/60 pt-2">
            <span className="px-2 pb-1 text-xs text-muted-foreground">Archived</span>
            {archived.map((c) => row(c, false))}
          </div>
        ) : null}
      </div>
      {writable ? (
        <Button size="sm" className="mt-3 self-start" onClick={() => setAdding(null)}>
          <PlusIcon />
          New category
        </Button>
      ) : null}
    </Dialog>
  );
}
