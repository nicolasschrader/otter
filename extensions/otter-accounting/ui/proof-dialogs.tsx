import { mailApi, useOpenWorkspace, type MessageTarget } from "@otter/otter-web/extension-kit";
import { Button } from "@otter/ui/components/button";
import { Dialog } from "@otter/ui/components/dialog";
import { Field } from "@otter/ui/components/field";
import { Input } from "@otter/ui/components/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@otter/ui/components/select";
import { toast } from "@otter/ui/components/toast";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import {
  accountingApi,
  type Entry,
  type Proof,
  type ProofSays,
  type Workspace,
} from "../shared/api";
import { shortDay } from "../shared/filters";
import {
  errorText,
  useAccountingStatus,
  useOverview,
  useProofMatches,
  useProofs,
  useRefresh,
  useWorkspaces,
} from "../shared/hooks";
import { editableMoney, formatMoney, parseMoney } from "../shared/money";
import { close, useChange } from "./actions";

const EMAIL = "__email__";
export const senders = new Set<(email: MessageTarget) => void>();

/** A message's "Send to Accounting": asks what of it to keep as proof, and where. */
export function sendToAccounting(email: MessageTarget): void {
  for (const send of senders) send(email);
}

/**
 * Keeps an email's attachment, or the email itself, as proof in a workspace. Only what's chosen
 * leaves the mailbox, with where it came from; it waits there to be put on an entry.
 */
export function SendToAccounting({
  email,
  onClose,
}: {
  email: MessageTarget;
  onClose: () => void;
}) {
  const status = useAccountingStatus();
  const connected = status.data?.connected === true;
  const workspaces = (useWorkspaces(connected).data ?? []).filter((w) => w.role !== "viewer");
  const message = useQuery({
    queryKey: ["otter-accounting", "message", email.accountId, email.messageId],
    queryFn: () => mailApi.getMessage(email.accountId, email.messageId),
  });
  const files = (message.data?.attachments ?? []).filter((a) => !a.contentId);
  const [choice, setChoice] = useState<string | null>(null);
  const picked = choice ?? files[0]?.id ?? EMAIL;
  const [where, setWhere] = useState<string | null>(null);
  const workspace =
    workspaces.find((w) => w.id === where) ??
    workspaces.find((w) => w.kind === "personal") ??
    workspaces[0];
  const [pending, setPending] = useState(false);
  const openWorkspace = useOpenWorkspace();
  const refresh = useRefresh();
  const send = async () => {
    if (!workspace) return;
    setPending(true);
    try {
      const kept = await accountingApi.proofFromMessage(workspace.id, {
        accountId: email.accountId,
        messageId: email.messageId,
        ...(picked === EMAIL ? {} : { attachmentId: picked }),
      });
      onClose();
      void refresh(workspace.id);
      toast.success(
        kept.batch
          ? `Sent “${kept.data.name}” to Accounting`
          : `Accounting already has “${kept.data.name}”`,
        {
          action: {
            label: "Open",
            onClick: () => openWorkspace("accounting", { location: workspace.id }),
          },
        },
      );
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setPending(false);
    }
  };
  return (
    <Dialog
      open
      title="Send to Accounting"
      description="Keeps it as proof in the workspace you choose, with a way back to this email. It waits there until you put it on an entry."
      onOpenChange={(open) => !open && !pending && onClose()}
      confirmLabel={pending ? "Sending…" : "Send"}
      confirmDisabled={!connected || !workspace || !message.data || pending}
      onConfirm={send}
    >
      {status.data && !connected ? (
        <p className="text-sm text-muted-foreground">Sign in to Otter to use Accounting.</p>
      ) : (
        <div className="flex flex-col gap-4">
          <Field label="What to send">
            <Select
              value={picked}
              items={[
                ...files.map((f) => ({ value: f.id, label: f.filename })),
                { value: EMAIL, label: "The email itself" },
              ]}
              onValueChange={setChoice}
            >
              <SelectTrigger aria-label="What to send">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {files.map((f) => (
                  <SelectItem key={f.id} value={f.id}>
                    {f.filename}
                  </SelectItem>
                ))}
                <SelectItem value={EMAIL}>The email itself</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          {workspaces.length > 1 ? (
            <Field label="Workspace">
              <Select
                value={workspace?.id ?? null}
                items={workspaces.map((w) => ({ value: w.id, label: w.name }))}
                onValueChange={setWhere}
              >
                <SelectTrigger aria-label="Workspace">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {workspaces.map((w) => (
                    <SelectItem key={w.id} value={w.id}>
                      {w.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          ) : null}
        </div>
      )}
    </Dialog>
  );
}

/** The proofs that are on no entry yet: sent from mail, or added without one. */
const saysText = (says: ProofSays) =>
  [
    formatMoney(says.amountMinor, says.currency),
    says.issuedOn && shortDay(says.issuedOn),
    says.merchant,
  ]
    .filter(Boolean)
    .join(" · ");

/**
 * Proof that waits for its entry. One that has been read (by the user here, or by their agent)
 * is shown the entry it looks to be for; matching puts it there.
 */
export function ProofsDialog({ workspace }: { workspace: Workspace }) {
  const proofs = useProofs(workspace.id, true);
  const matches = useProofMatches(workspace.id).data ?? [];
  const accounts = useOverview(workspace.id).data?.accounts ?? [];
  const change = useChange(workspace.id);
  const writable = workspace.role !== "viewer";
  const match = (pairs: [string, string][]) =>
    change(
      () => accountingApi.matchProofs(workspace.id, pairs),
      ({ data }) => (data.matched === 1 ? "Matched a receipt" : `Matched ${data.matched} receipts`),
    );
  return (
    <Dialog
      open
      size="large"
      title="Receipts to match"
      description="Proof that isn't on an entry yet. Once a receipt's total is known, Otter finds the entry it's for; your agent can read them for you."
      onOpenChange={(open) => !open && close()}
      {...(writable
        ? {
            confirmLabel: matches.length > 1 ? `Match all ${matches.length}` : "Match",
            confirmDisabled: !matches.length,
            onConfirm: async () => {
              if (await match(matches.map((m) => [m.proof.id, m.entry.id]))) close();
            },
          }
        : {})}
    >
      <div className="flex max-h-[26rem] flex-col overflow-y-auto">
        {proofs.data?.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">Nothing is waiting.</p>
        ) : null}
        {proofs.error ? (
          <p className="py-6 text-center text-sm text-muted-foreground">
            {errorText(proofs.error)}
          </p>
        ) : null}
        {(proofs.data ?? []).map((proof) => {
          const entry = matches.find((m) => m.proof.id === proof.id)?.entry;
          return (
            <WaitingProof
              key={proof.id}
              workspace={workspace}
              proof={proof}
              entry={entry}
              account={accounts.find((a) => a.id === entry?.accountId)?.name}
              onMatch={() => entry && void match([[proof.id, entry.id]])}
            />
          );
        })}
      </div>
    </Dialog>
  );
}

function WaitingProof({
  workspace,
  proof,
  entry,
  account,
  onMatch,
}: {
  workspace: Workspace;
  proof: Proof;
  entry: Entry | undefined;
  account: string | undefined;
  onMatch: () => void;
}) {
  const change = useChange(workspace.id);
  const writable = workspace.role !== "viewer";
  const currency = proof.says?.currency ?? workspace.currency;
  const [editing, setEditing] = useState(false);
  const [amount, setAmount] = useState("");
  const [day, setDay] = useState("");
  const [merchant, setMerchant] = useState("");
  const minor = parseMoney(amount, currency);
  const edit = () => {
    setAmount(proof.says ? editableMoney(proof.says.amountMinor, currency) : "");
    setDay(proof.says?.issuedOn ?? "");
    setMerchant(proof.says?.merchant ?? "");
    setEditing(true);
  };
  const save = async () => {
    if (minor === null || minor === 0) return;
    const done = await change(() =>
      accountingApi.describeProof(workspace.id, proof.id, {
        amountMinor: Math.abs(minor),
        currency,
        issuedOn: day || null,
        merchant: merchant.trim() || null,
      }),
    );
    if (done) setEditing(false);
  };
  return (
    <div className="flex flex-col gap-1.5 border-b border-border/40 py-2 last:border-b-0">
      <div className="flex min-h-8 items-center gap-3">
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-sm text-foreground">{proof.name}</span>
          <span className="truncate text-xs text-muted-foreground">
            {proof.says
              ? `${saysText(proof.says)} · `
              : proof.origin?.subject
                ? `From “${proof.origin.subject}” · `
                : ""}
            Added {shortDay(proof.addedAt.slice(0, 10))}
          </span>
        </div>
        <Button
          size="xs"
          variant="ghost-muted"
          onClick={() =>
            void accountingApi
              .openProof(workspace.id, proof.id, proof.name)
              .catch((error) => toast.error(errorText(error)))
          }
        >
          Open
        </Button>
        {writable && !editing ? (
          <Button size="xs" variant="ghost-muted" onClick={edit}>
            {proof.says ? "Edit" : "What it says…"}
          </Button>
        ) : null}
        {writable ? (
          <Button
            size="xs"
            variant="ghost-muted"
            onClick={() =>
              void change(
                () => accountingApi.removeProof(workspace.id, proof.id),
                `Removed ${proof.name}`,
              )
            }
          >
            Remove
          </Button>
        ) : null}
      </div>
      {editing ? (
        <form
          className="flex flex-col gap-2 pb-1"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <div className="flex items-end gap-2">
            <Field label="Total" className="w-28">
              <Input
                autoFocus
                inputMode="decimal"
                placeholder="0.00"
                value={amount}
                className="text-right tabular-nums"
                onChange={(e) => setAmount(e.target.value)}
              />
            </Field>
            <Field label="Dated" className="w-40">
              <Input
                type="date"
                value={day}
                max="9999-12-31"
                onChange={(e) => setDay(e.target.value)}
              />
            </Field>
            <Field label="From" className="min-w-0 flex-1">
              <Input
                value={merchant}
                maxLength={200}
                placeholder="Who issued it"
                onChange={(e) => setMerchant(e.target.value)}
              />
            </Field>
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost-muted" onClick={() => setEditing(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={minor === null || minor === 0}>
              Save
            </Button>
          </div>
        </form>
      ) : entry ? (
        <div className="flex min-h-8 items-center gap-3 rounded-md bg-muted/50 py-1 pr-1 pl-3">
          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
            Looks like {shortDay(entry.bookedOn)} · {entry.merchant ?? entry.description}
            {account ? ` · ${account}` : ""}
          </span>
          <span className="text-xs text-foreground tabular-nums">
            {formatMoney(entry.amountMinor, entry.currency)}
          </span>
          {writable ? (
            <Button size="xs" onClick={onMatch}>
              Match
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
