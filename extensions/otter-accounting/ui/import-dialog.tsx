import { Dialog } from "@otter/ui/components/dialog";
import { Field } from "@otter/ui/components/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@otter/ui/components/select";
import { Switch } from "@otter/ui/components/switch";
import { toast } from "@otter/ui/components/toast";
import { cn } from "@otter/ui/lib/utils";
import { FileSpreadsheetIcon } from "lucide-react";
import { useEffect, useRef, useState, type DragEvent } from "react";

import { accountingApi, type ImportLine, type ImportPreview, type Workspace } from "../shared/api";
import { shortDay } from "../shared/filters";
import { errorText, useOverview } from "../shared/hooks";
import { isCoda, parseCoda, type CodaStatement } from "../shared/import/coda";
import {
  FIELDS,
  FIELD_LABELS,
  columnNames,
  guessMapping,
  mapRows,
  type DateFormat,
  type Field as MappedField,
  type Mapping,
} from "../shared/import/mapping";
import { decodeText, readDelimited, readWorkbook } from "../shared/import/table";
import { formatMoney, minorDigits } from "../shared/money";
import { openDialog, useChange } from "./actions";

const MAX_BYTES = 20 * 1024 * 1024;
const MAX_LINES = 20_000;
const NONE = "__none__";
const NO_LINES: ImportLine[] = [];

type Read =
  | {
      kind: "table";
      format: "csv" | "xlsx";
      name: string;
      sheets: { name: string; rows: string[][] }[];
    }
  | { kind: "coda"; name: string; statements: CodaStatement[] };

async function readFile(file: File): Promise<Read> {
  if (file.size > MAX_BYTES) throw new Error(`${file.name} is over 20 MB.`);
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (/\.xlsx?$/i.test(file.name)) {
    const sheets = (await readWorkbook(bytes)).filter((s) => s.rows.length);
    if (!sheets.length) throw new Error(`${file.name} has no rows.`);
    return { kind: "table", format: "xlsx", name: file.name, sheets };
  }
  const text = decodeText(bytes);
  if (isCoda(text)) return { kind: "coda", name: file.name, statements: parseCoda(text) };
  const rows = readDelimited(text);
  if (rows.length < 2) throw new Error(`${file.name} doesn't look like a statement.`);
  return { kind: "table", format: "csv", name: file.name, sheets: [{ name: file.name, rows }] };
}

const DATE_FORMAT_LABELS: Record<DateFormat, string> = {
  ymd: "Year, month, day",
  dmy: "Day, month, year",
  mdy: "Month, day, year",
};

const digitsOnly = (text: string | null) => (text ?? "").replace(/\W/g, "").toUpperCase();

/**
 * A statement into the ledger: read on this device, its columns matched to the ledger's, and
 * checked against what the ledger already holds before anything is added.
 */
export function ImportDialog({
  workspace,
  accountId,
  file,
}: {
  workspace: Workspace;
  accountId?: string;
  file?: File;
}) {
  const accounts = (useOverview(workspace.id).data?.accounts ?? []).filter((a) => !a.archived);
  const change = useChange(workspace.id);
  const input = useRef<HTMLInputElement>(null);
  const [read, setRead] = useState<Read | null>(null);
  const [part, setPart] = useState(0);
  // A table's columns, sheet by sheet: guessed when the file is read, then the user's.
  const [mappings, setMappings] = useState<Mapping[]>([]);
  const [chosen, setChosen] = useState<string | null>(accountId ?? null);
  const [reading, setReading] = useState(false);
  const [over, setOver] = useState(false);
  // What the ledger said of the lines `asked` names: stale once what's asked changes.
  const [checked, setChecked] = useState<{
    asked: string;
    preview?: ImportPreview;
    error?: string;
  } | null>(null);
  const [pending, setPending] = useState(false);
  // Kept for the dialog's life: sent again after a failure, it imports once.
  const [key] = useState(() => crypto.randomUUID());

  const statement = read?.kind === "coda" ? read.statements[part] : undefined;
  // A CODA statement names its account: the one here with that IBAN is the first guess.
  const byIban = statement?.iban
    ? accounts.find((a) => digitsOnly(a.number) === digitsOnly(statement.iban))
    : undefined;
  const account =
    accounts.find((a) => a.id === chosen) ?? byIban ?? (accounts.length === 1 ? accounts[0] : null);

  const rows = read?.kind === "table" ? read.sheets[part]!.rows : null;
  const mapping = mappings[part] ?? null;
  const digits = account ? minorDigits(account.currency) : 2;
  const mapped = rows && mapping ? mapRows(rows, mapping, digits) : null;
  const lines = statement?.lines ?? mapped?.lines ?? NO_LINES;
  const tooMany = lines.length > MAX_LINES;
  // The lines are read again on each render: what they were read from says when they changed.
  const asked =
    account && lines.length && !tooMany
      ? JSON.stringify([account.id, part, mapping, digits])
      : null;

  const open = async (picked: File | undefined) => {
    if (!picked) return;
    setReading(true);
    try {
      const next = await readFile(picked);
      setRead(next);
      setChecked(null);
      setPart(0);
      setMappings(next.kind === "table" ? next.sheets.map((s) => guessMapping(s.rows)) : []);
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setReading(false);
    }
  };
  const first = useRef(file);
  useEffect(() => {
    void open(first.current);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- the file the dialog opened with, once.
  }, []);

  useEffect(() => {
    if (!asked || !account) return;
    let current = true;
    const answer = (found: { preview?: ImportPreview; error?: string }) =>
      current && setChecked({ asked, ...found });
    const timer = setTimeout(() => {
      void accountingApi.previewImport(workspace.id, { accountId: account.id, lines }).then(
        (preview) => answer({ preview }),
        (error) => answer({ error: errorText(error) }),
      );
    }, 250);
    return () => {
      current = false;
      clearTimeout(timer);
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- `asked` names the account and the lines.
  }, [workspace.id, asked]);
  const fresh = checked?.asked === asked ? checked : null;
  const preview = fresh?.preview ?? null;
  const checking = fresh?.error ?? null;

  const run = async () => {
    if (!account || !read) return;
    setPending(true);
    const done = await change(
      () =>
        accountingApi.importLines(workspace.id, {
          accountId: account.id,
          name: read.name,
          format: read.kind === "coda" ? "coda" : read.format,
          lines,
          key,
        }),
      ({ data }) =>
        data.added
          ? `Imported ${data.added === 1 ? "an entry" : `${data.added.toLocaleString()} entries`} into ${account.name}`
          : "Nothing new: the ledger already had every line",
    );
    setPending(false);
    if (done) openDialog(null);
  };

  const setMapping = (patch: Partial<Mapping>) =>
    setMappings((now) => now.map((m, i) => (i === part ? { ...m, ...patch } : m)));
  const names = rows && mapping ? columnNames(rows, mapping) : [];
  const parts =
    read?.kind === "coda"
      ? read.statements.map((s, i) => s.iban ?? `Statement ${i + 1}`)
      : (read?.sheets.map((s) => s.name) ?? []);

  return (
    <Dialog
      open
      size="xl"
      title="Import statement"
      description={
        read
          ? undefined
          : "A statement exported from your bank: CSV, Excel or CODA. It's read on this device; only its lines are sent to Accounting."
      }
      onOpenChange={(next) => !next && !pending && openDialog(null)}
      confirmLabel={
        pending
          ? "Importing…"
          : preview
            ? preview.new
              ? `Import ${preview.new.toLocaleString()} ${preview.new === 1 ? "entry" : "entries"}`
              : "Nothing new"
            : "Import"
      }
      confirmDisabled={!read || !account || !preview?.new || pending || tooMany}
      onConfirm={run}
      secondaryAction={
        read ? { label: "Choose another file", onClick: () => setRead(null) } : undefined
      }
    >
      <input
        ref={input}
        type="file"
        accept=".csv,.txt,.tsv,.xls,.xlsx,.cod,.coda,.cd2"
        className="hidden"
        onChange={(e) => {
          void open(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      {read ? (
        <div className="flex flex-col gap-4">
          <div className="grid grid-cols-2 gap-3">
            <Field label="Into">
              <Select
                value={account?.id ?? null}
                items={accounts.map((a) => ({ value: a.id, label: a.name }))}
                onValueChange={setChosen}
              >
                <SelectTrigger aria-label="Account">
                  <SelectValue placeholder="Choose an account" />
                </SelectTrigger>
                <SelectContent>
                  {accounts.map((a) => (
                    <SelectItem key={a.id} value={a.id}>
                      {a.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            {parts.length > 1 ? (
              <Field label={read.kind === "coda" ? "Statement" : "Sheet"}>
                <Select
                  value={String(part)}
                  items={parts.map((label, i) => ({ value: String(i), label }))}
                  onValueChange={(next) => next !== null && setPart(Number(next))}
                >
                  <SelectTrigger aria-label={read.kind === "coda" ? "Statement" : "Sheet"}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {parts.map((label, i) => (
                      // oxlint-disable-next-line react/no-array-index-key -- a file's sheets, in its order.
                      <SelectItem key={i} value={String(i)}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
            ) : null}
          </div>

          {mapping ? (
            <div className="flex flex-col gap-2.5">
              <span className="text-body text-muted-foreground">
                Which of the file's columns is which
              </span>
              <div className="grid grid-cols-3 gap-x-3 gap-y-2.5">
                {FIELDS.map((field) => (
                  <ColumnSelect
                    key={field}
                    field={field}
                    names={names}
                    value={mapping.columns[field]}
                    onChange={(column) =>
                      setMapping({ columns: { ...mapping.columns, [field]: column } })
                    }
                  />
                ))}
                <Field label="Dates are written">
                  <Select
                    value={mapping.dateFormat}
                    items={Object.entries(DATE_FORMAT_LABELS).map(([value, label]) => ({
                      value,
                      label,
                    }))}
                    onValueChange={(next) => next && setMapping({ dateFormat: next as DateFormat })}
                  >
                    <SelectTrigger aria-label="Date format">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {Object.entries(DATE_FORMAT_LABELS).map(([value, label]) => (
                        <SelectItem key={value} value={value}>
                          {label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
                <Field label="Decimals after a">
                  <Select
                    value={mapping.decimal}
                    items={[
                      { value: ",", label: "Comma (12,50)" },
                      { value: ".", label: "Point (12.50)" },
                    ]}
                    onValueChange={(next) => next && setMapping({ decimal: next as "." | "," })}
                  >
                    <SelectTrigger aria-label="Decimal separator">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value=",">Comma (12,50)</SelectItem>
                      <SelectItem value=".">Point (12.50)</SelectItem>
                    </SelectContent>
                  </Select>
                </Field>
              </div>
              <label className="flex items-center gap-2 text-body text-foreground">
                <Switch
                  checked={mapping.invert}
                  onCheckedChange={(checked: boolean) => setMapping({ invert: Boolean(checked) })}
                />
                The file writes money out as a positive amount
              </label>
            </div>
          ) : null}

          <LinesPreview
            lines={lines}
            statuses={preview?.lines}
            currency={account?.currency ?? workspace.currency}
          />

          <p className="text-body text-muted-foreground">
            {!account
              ? "Choose the account these lines belong to."
              : tooMany
                ? `That's ${lines.length.toLocaleString()} lines: import at most ${MAX_LINES.toLocaleString()} at a time.`
                : !lines.length
                  ? "No line could be read with these columns."
                  : checking
                    ? checking
                    : preview
                      ? [
                          `${preview.new.toLocaleString()} new`,
                          preview.duplicates
                            ? `${preview.duplicates.toLocaleString()} already in the ledger, left out`
                            : null,
                          mapped?.skipped.length
                            ? `${mapped.skipped.length} unreadable (row ${mapped.skipped[0]!.row + 1}: ${mapped.skipped[0]!.reason})`
                            : null,
                        ]
                          .filter(Boolean)
                          .join(" · ")
                      : "Checking against the ledger…"}
          </p>
        </div>
      ) : (
        <button
          type="button"
          disabled={reading}
          onClick={() => input.current?.click()}
          onDragOver={(e: DragEvent) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e: DragEvent) => {
            e.preventDefault();
            setOver(false);
            void open(e.dataTransfer.files[0]);
          }}
          className={cn(
            "flex h-44 w-full flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border text-sm text-muted-foreground outline-none hover:bg-foreground/[0.03] focus-visible:ring-2 focus-visible:ring-focus-ring",
            over && "border-focus-ring bg-foreground/[0.04]",
          )}
        >
          <FileSpreadsheetIcon className="size-6" />
          {reading ? "Reading…" : "Drop a statement here, or choose a file"}
        </button>
      )}
    </Dialog>
  );
}

function ColumnSelect({
  field,
  names,
  value,
  onChange,
}: {
  field: MappedField;
  names: string[];
  value: number | undefined;
  onChange: (column: number | undefined) => void;
}) {
  const items = [
    { value: NONE, label: "Not in the file" },
    ...names.map((name, i) => ({ value: String(i), label: name })),
  ];
  return (
    <Field label={FIELD_LABELS[field]}>
      <Select
        value={value === undefined ? NONE : String(value)}
        items={items}
        onValueChange={(next) =>
          onChange(next === null || next === NONE ? undefined : Number(next))
        }
      >
        <SelectTrigger aria-label={FIELD_LABELS[field]}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {items.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  );
}

function LinesPreview({
  lines,
  statuses,
  currency,
}: {
  lines: ImportLine[];
  statuses: ImportPreview["lines"] | undefined;
  currency: string;
}) {
  if (!lines.length) return null;
  const shown = lines.slice(0, 6);
  return (
    <div className="overflow-hidden rounded-lg border border-border/60">
      {shown.map((line, i) => {
        const duplicate = statuses?.[i] === "duplicate";
        return (
          <div
            // oxlint-disable-next-line react/no-array-index-key -- a file's lines, in its order.
            key={i}
            className={cn(
              "grid h-8 grid-cols-[5rem_minmax(0,1fr)_7.5rem_7rem] items-center gap-3 border-b border-border/40 px-3 text-body last:border-b-0",
              duplicate && "text-muted-foreground",
            )}
          >
            <span className="text-muted-foreground tabular-nums">{shortDay(line.bookedOn)}</span>
            <span className="truncate">{line.counterparty ?? line.description}</span>
            <span className="truncate text-xs text-muted-foreground">
              {duplicate ? "Already in the ledger" : ""}
            </span>
            <span className="text-right tabular-nums">
              {formatMoney(line.amountMinor, currency, true)}
            </span>
          </div>
        );
      })}
      {lines.length > shown.length ? (
        <div className="flex h-7 items-center border-t border-border/40 px-3 text-xs text-muted-foreground">
          and {(lines.length - shown.length).toLocaleString()} more
        </div>
      ) : null}
    </div>
  );
}
