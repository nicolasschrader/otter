import { useState } from "react";
import { create } from "zustand";
import { Checkbox } from "@otter/ui/components/checkbox";
import { Dialog } from "@otter/ui/components/dialog";
import { Field } from "@otter/ui/components/field";
import { Input } from "@otter/ui/components/input";
import { Switch } from "@otter/ui/components/switch";
import { Text } from "@otter/ui/components/text";
import { Toggle, ToggleGroup } from "@otter/ui/components/toggle-group";
import { getAccountDisplayName } from "@otter/client/mail/account-style";
import { useCombinedCounts } from "@otter/client/mail/hooks";
import {
  newPresetId,
  TRIAGE_RANGES,
  triageRules,
  type TriagePreset,
  type TriageRange,
} from "@otter/client/mail/triage";
import type { MailAccount } from "@otter/client/mail/types";
import { AccountPicture } from "../mail/account-picture";
import { deleteThreadPreset, saveThreadPreset, useThreadPresets } from "./presets";
import { useSince } from "./use-since";

type EditorStore = {
  editing: TriagePreset | null;
  open: (preset?: TriagePreset) => void;
  close: () => void;
};

export const usePresetEditor = create<EditorStore>((set) => ({
  editing: null,
  open: (preset) =>
    set({
      editing: preset ?? {
        id: newPresetId(),
        name: "",
        mailboxes: [],
        range: "7d",
        unreadOnly: true,
      },
    }),
  close: () => set({ editing: null }),
}));

export function PresetEditor({
  accounts,
  onSaved,
}: {
  accounts: MailAccount[];
  onSaved: (id: string) => void;
}) {
  const editing = usePresetEditor((s) => s.editing);
  const close = usePresetEditor((s) => s.close);
  return editing ? (
    <EditorDialog
      key={editing.id}
      preset={editing}
      accounts={accounts}
      onClose={close}
      onSaved={onSaved}
    />
  ) : null;
}

const sameMailbox = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

function EditorDialog({
  preset,
  accounts,
  onClose,
  onSaved,
}: {
  preset: TriagePreset;
  accounts: MailAccount[];
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const isNew = !useThreadPresets().some((p) => p.id === preset.id);
  const [name, setName] = useState(preset.name);
  // Mailboxes not on this computer stay picked: the filter follows the account elsewhere.
  const [mailboxes, setMailboxes] = useState(preset.mailboxes);
  const [range, setRange] = useState<TriageRange>(preset.range);
  const [unreadOnly, setUnreadOnly] = useState(preset.unreadOnly);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const draft: TriagePreset = { id: preset.id, name: name.trim(), mailboxes, range, unreadOnly };
  const since = useSince(range);
  const rules = triageRules(draft, accounts);
  const counts = useCombinedCounts(rules, `threads-draft:${preset.id}`, true, since);
  const picked = (account: MailAccount) => mailboxes.some((m) => sameMailbox(m, account.id));
  const pick = (account: MailAccount, on: boolean) =>
    setMailboxes((prev) =>
      on ? [...prev, account.id] : prev.filter((m) => !sameMailbox(m, account.id)),
    );
  const threads = counts.data?.threads;

  return (
    <>
      <Dialog
        open={!confirmDelete}
        onOpenChange={(next) => {
          if (!next && !confirmDelete) onClose();
        }}
        size="large"
        title={isNew ? "New filter" : `Edit “${preset.name}”`}
        description="Which mail Threads goes through: from which mailboxes, and how far back."
        confirmLabel={isNew ? "Create filter" : "Save filter"}
        confirmDisabled={!draft.name}
        onConfirm={() => {
          saveThreadPreset(draft);
          onClose();
          onSaved(draft.id);
        }}
        destructiveAction={
          isNew ? undefined : { label: "Delete filter", onClick: () => setConfirmDelete(true) }
        }
      >
        <Field label="Name">
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Work this week"
            autoFocus={isNew}
          />
        </Field>
        <Field
          label="Mailboxes"
          description={
            mailboxes.length === 0
              ? "None picked: every mailbox, new ones too."
              : accounts.some(picked)
                ? undefined
                : "The mailboxes picked aren't on this computer."
          }
        >
          <div className="flex flex-col rounded-xl border border-border/60 p-1">
            {accounts.map((account) => (
              <label
                key={account.id}
                className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-body hover:bg-accent-surface/40"
              >
                <Checkbox
                  checked={picked(account)}
                  onCheckedChange={(checked) => pick(account, checked)}
                />
                <AccountPicture account={account} className="size-5 rounded-md text-3xs" />
                <span className="truncate text-foreground">{getAccountDisplayName(account)}</span>
                <span className="min-w-0 truncate text-muted-foreground">{account.email}</span>
              </label>
            ))}
          </div>
        </Field>
        <Field label="From">
          <ToggleGroup
            aria-label="From"
            className="w-full"
            value={[range]}
            onValueChange={(next) => {
              if (next[0]) setRange(next[0] as TriageRange);
            }}
          >
            {TRIAGE_RANGES.map((r) => (
              <Toggle key={r.range} value={r.range} className="flex-1">
                {r.label}
              </Toggle>
            ))}
          </ToggleGroup>
        </Field>
        <Field
          orientation="horizontal"
          label="Only unread mail"
          description="Off, it goes through everything in the Inbox."
        >
          <Switch
            checked={unreadOnly}
            onCheckedChange={(checked: boolean) => setUnreadOnly(checked)}
          />
        </Field>
        <p className="text-body text-muted-foreground">
          {rules.length === 0
            ? "None of these mailboxes are signed in on this computer"
            : threads === undefined
              ? "Counting…"
              : threads === 1
                ? "1 conversation right now"
                : `${threads.toLocaleString()} conversations right now`}
        </p>
      </Dialog>
      <Dialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={`Delete “${preset.name}”?`}
        confirmLabel="Delete filter"
        confirmVariant="destructive"
        onConfirm={() => {
          deleteThreadPreset(preset.id);
          setConfirmDelete(false);
          onClose();
        }}
      >
        <Text variant="small">The filter leaves Threads. Your mail isn't touched.</Text>
      </Dialog>
    </>
  );
}
