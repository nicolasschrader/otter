import type { ImportLine } from "@otter/contracts/accounting";

export const FIELDS = [
  "bookedOn",
  "valueOn",
  "amount",
  "debit",
  "credit",
  "description",
  "counterparty",
  "counterpartyAccount",
  "reference",
  "externalId",
] as const;
export type Field = (typeof FIELDS)[number];

/** What each field is called in the mapping UI. */
export const FIELD_LABELS: Record<Field, string> = {
  bookedOn: "Date",
  valueOn: "Value date",
  amount: "Amount",
  debit: "Money out",
  credit: "Money in",
  description: "Description",
  counterparty: "Counterparty",
  counterpartyAccount: "Counterparty account",
  reference: "Reference",
  externalId: "Bank's id",
};

export const DATE_FORMATS = ["ymd", "dmy", "mdy"] as const;
export type DateFormat = (typeof DATE_FORMATS)[number];

export type Mapping = {
  /** Index of the header row; data starts after it. -1: no header, data starts at row 0. */
  headerRow: number;
  /** Column index per field. `amount` (signed) or `debit`+`credit` (either may be absent). */
  columns: Partial<Record<Field, number>>;
  dateFormat: DateFormat;
  decimal: "." | ",";
  /** The file writes money out as positive (some card exports): flip every sign. */
  invert: boolean;
};

/**
 * What banks call each field, as `headerName` reads a header, the likeliest first: a file with
 * both "Booking date" and "Date" books on the first, and Belfius's "Transactie" (every line has
 * one) describes a line better than its "Mededelingen" (card payments have none).
 */
const NAMES: Record<Field, string[]> = {
  bookedOn: [
    "booking date",
    "completed date",
    "date completed",
    "boekingsdatum",
    "boekdatum",
    "date de comptabilisation",
    "date comptable",
    "buchungstag",
    "buchungsdatum",
    "transaction date",
    "date",
    "datum",
  ],
  valueOn: ["value date", "valutadatum", "date valeur", "date de valeur", "wertstellung", "valuta"],
  amount: ["amount", "bedrag", "montant", "betrag"],
  debit: ["debit", "debet", "af", "paid out", "money out", "soll"],
  credit: ["credit", "bij", "paid in", "money in", "haben"],
  description: [
    "description",
    "omschrijving",
    "libelle",
    "libelles",
    "payment reference",
    "verwendungszweck",
    "transactie",
    "transaction",
    "mededeling",
    "mededelingen",
    "communication",
    "communications",
    "buchungstext",
    "bericht",
    "message",
  ],
  counterparty: [
    "counterparty",
    "counterparty name",
    "tegenpartij",
    "naam tegenpartij",
    "naam tegenpartij bevat",
    "contrepartie",
    "nom contrepartie",
    "nom contrepartie contient",
    "payee",
    "partner name",
    "beneficiary",
    "name zahlungsbeteiligter",
    "beguenstigter zahlungspflichtiger",
    "empfanger",
  ],
  counterpartyAccount: [
    "counterparty account",
    "rekening tegenpartij",
    "rekeningnummer tegenpartij",
    "tegenrekening",
    "compte contrepartie",
    "compte partie adverse",
    "partner iban",
    "beneficiary iban",
    "iban zahlungsbeteiligter",
    "kontonummer iban",
    "iban",
    "account number",
  ],
  reference: [
    "reference",
    "referentie",
    "referenz",
    "structured communication",
    "gestructureerde mededeling",
    "communication structuree",
  ],
  externalId: ["id", "transaction id"],
};

const SAMPLE = 200;
const TOTALS = /total|totaal|saldo|solde|balance|summe/i;

const headerName = (header: string) =>
  header
    .replace(/\([A-Z]{3}\)/g, "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

const column = (rows: string[][], index: number) =>
  rows.map((row) => row[index]?.trim() ?? "").filter(Boolean);

const mostly = (cells: string[], test: (cell: string) => boolean) =>
  cells.filter(test).length * 2 > cells.length;

const isDate = (cell: string) => DATE_FORMATS.some((format) => parseDate(cell, format));

function matchHeader(header: string[], data: string[][]): Partial<Record<Field, number>> {
  const names = header.map(headerName);
  const columns: Partial<Record<Field, number>> = {};
  for (const field of FIELDS) {
    if ((field === "debit" || field === "credit") && columns.amount !== undefined) continue;
    for (const name of NAMES[field]) {
      const index = names.indexOf(name);
      if (index < 0) continue;
      // "Valuta" is the value date at KBC and the currency elsewhere.
      const cells = column(data, index);
      const dated = field === "bookedOn" || field === "valueOn";
      if (dated && cells.length && !mostly(cells, isDate)) continue;
      columns[field] = index;
      break;
    }
  }
  return columns;
}

function findHeader(rows: string[][]): number {
  let found = -1;
  let most = 1;
  rows.slice(0, 50).forEach((row, index) => {
    const matched = Object.keys(matchHeader(row, [])).length;
    if (matched > most) {
      found = index;
      most = matched;
    }
  });
  return found;
}

function decimalIn(text: string): "." | "," | null {
  const last = Math.max(text.lastIndexOf("."), text.lastIndexOf(","));
  if (last < 0) return null;
  const mark = text[last] as "." | ",";
  const other = mark === "." ? "," : ".";
  if (text.includes(other)) return mark;
  const grouped = text.indexOf(mark) !== last || /^\d{3}(\D|$)/.test(text.slice(last + 1));
  return grouped ? other : mark;
}

function guessDecimal(cells: string[]): "." | "," {
  const votes = cells.map(decimalIn);
  const commas = votes.filter((vote) => vote === ",").length;
  return commas > votes.filter((vote) => vote === ".").length ? "," : ".";
}

function guessDateFormat(cells: string[]): DateFormat {
  // 01/02/2026 reads both ways: European banks outnumber American ones here.
  const order = cells.every((cell) => /^\d{4}/.test(cell))
    ? DATE_FORMATS
    : (["dmy", "mdy", "ymd"] as const);
  const read = (format: DateFormat) => cells.filter((cell) => parseDate(cell, format)).length;
  return order.reduce((best, format) => (read(format) > read(best) ? format : best));
}

function guessByContent(data: string[][]): Partial<Record<Field, number>> {
  const width = data.reduce((most, row) => Math.max(most, row.length), 0);
  const columns: Partial<Record<Field, number>> = {};
  let longest = 0;
  for (let index = 0; index < width; index++) {
    const cells = column(data, index);
    const decimal = guessDecimal(cells);
    if (mostly(cells, isDate)) columns.bookedOn ??= index;
    else if (mostly(cells, (cell) => /[.,]\d/.test(cell) && parseAmount(cell, decimal, 2) !== null))
      columns.amount ??= index;
    else {
      const length = cells.join("").length;
      if (length > longest) {
        longest = length;
        columns.description = index;
      }
    }
  }
  return columns;
}

/** The first guess for a table: its header row (banks put preamble lines above it), the column of each field by its header's name in English, Dutch, French or German, and the date format and decimal mark its data is written in. A table with no header is guessed from its data. */
export function guessMapping(rows: string[][]): Mapping {
  const headerRow = findHeader(rows);
  const data = rows.slice(headerRow + 1, headerRow + 1 + SAMPLE);
  const columns = headerRow < 0 ? guessByContent(data) : matchHeader(rows[headerRow]!, data);
  const cells = (field: Field) => {
    const index = columns[field];
    return index === undefined ? [] : column(data, index);
  };
  return {
    headerRow,
    columns,
    dateFormat: guessDateFormat(cells("bookedOn")),
    decimal: guessDecimal([...cells("amount"), ...cells("debit"), ...cells("credit")]),
    invert: false,
  };
}

function columnLetters(index: number): string {
  let letters = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    letters = String.fromCharCode(65 + ((n - 1) % 26)) + letters;
  }
  return letters;
}

/** The header names (or "Column A", "Column B"… when there's no header), for the mapping UI's selects. A name used twice gets a number, so each column has its own. */
export function columnNames(rows: string[][], mapping: Mapping): string[] {
  const header = rows[mapping.headerRow] ?? [];
  const width = rows.reduce((most, row) => Math.max(most, row.length), 0);
  const seen = new Map<string, number>();
  return Array.from({ length: width }, (_, index) => {
    const name = header[index]?.trim() || `Column ${columnLetters(index)}`;
    const count = (seen.get(name) ?? 0) + 1;
    seen.set(name, count);
    return count > 1 ? `${name} (${count})` : name;
  });
}

const clip = (text: string, max: number) => text.slice(0, max) || null;

/** `digits`: the currency's minor-unit digits (2 for EUR). Rows that can't be read (no date, no amount) are skipped with why, `row` being their index in `rows`; a totals/blank row is skipped silently. `raw` on each line is the row keyed by column name (cells capped to fit the schema). Description falls back to the counterparty when the description column is empty. */
export function mapRows(
  rows: string[][],
  mapping: Mapping,
  digits: number,
): { lines: ImportLine[]; skipped: { row: number; reason: string }[] } {
  const names = columnNames(rows, mapping);
  const lines: ImportLine[] = [];
  const skipped: { row: number; reason: string }[] = [];
  const read = (text: string) => (text ? parseAmount(text, mapping.decimal, digits) : 0);
  for (let index = mapping.headerRow + 1; index < rows.length; index++) {
    const row = rows[index]!;
    const cell = (field: Field) => {
      const at = mapping.columns[field];
      return at === undefined ? "" : (row[at]?.trim() ?? "");
    };
    const signed = mapping.columns.amount !== undefined;
    const date = cell("bookedOn");
    const money = signed ? cell("amount") : cell("debit") || cell("credit");
    if (!date && (!money || row.some((text) => TOTALS.test(text)))) continue;
    const bookedOn = parseDate(date, mapping.dateFormat);
    const out = read(cell("debit"));
    const into = read(cell("credit"));
    const amount = signed
      ? parseAmount(money, mapping.decimal, digits)
      : out === null || into === null
        ? null
        : Math.abs(into) - Math.abs(out);
    if (!bookedOn || !money || amount === null) {
      const reason = !date
        ? "No date."
        : !bookedOn
          ? `The date “${date}” can't be read.`
          : !money
            ? "No amount."
            : `The amount “${money}” can't be read.`;
      skipped.push({ row: index, reason });
      continue;
    }
    const counterparty = cell("counterparty");
    const raw: Record<string, string> = {};
    row.forEach((text, at) => {
      if (text) raw[names[at]!.slice(0, 200)] = text.slice(0, 2000);
    });
    lines.push({
      bookedOn,
      valueOn: parseDate(cell("valueOn"), mapping.dateFormat),
      amountMinor: mapping.invert && amount ? -amount : amount,
      description: (cell("description") || counterparty).slice(0, 1000),
      counterparty: clip(counterparty, 200),
      counterpartyAccount: clip(cell("counterpartyAccount").replace(/\s/g, ""), 64),
      reference: clip(cell("reference"), 200),
      externalId: clip(cell("externalId"), 200),
      raw,
    });
  }
  return { lines, skipped };
}

const NUMBER = {
  ".": /^(\d{1,3}(?:,\d{3})+|\d*)(?:\.(\d*))?$/,
  ",": /^(\d{1,3}(?:\.\d{3})+|\d*)(?:,(\d*))?$/,
};

/** "1.234,56" / "1,234.56" / "-12,5" / "(12.50)" / "12.50-" / "€ 12,50" / "+12.50" → integer minor units; null when it isn't a number, or when its marks aren't `decimal`'s ("12.50" with a decimal comma). More decimals than `digits` round half away from zero. */
export function parseAmount(text: string, decimal: "." | ",", digits: number): number | null {
  const clean = text.replace(/[\s'’€$£¥]|[A-Za-z]{3}/g, "");
  const negative = /^[-−]|[-−]$|^\(.*\)$/.test(clean);
  const match = NUMBER[decimal].exec(clean.replace(/^[-−+(]|[-−+)]$/g, ""));
  if (!match || !(match[1] || match[2])) return null;
  const fraction = (match[2] ?? "").padEnd(digits + 1, "0");
  const minor =
    Number(match[1]!.replace(/\D/g, "") + fraction.slice(0, digits)) +
    (fraction[digits]! >= "5" ? 1 : 0);
  if (minor > 1e13) return null;
  return negative && minor ? -minor : minor;
}

const YEAR_FIRST = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:\D|$)/;
const YEAR_LAST = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})(?:\D|$)/;

function day(year: string, month: string, date: string): string | null {
  const y = Number(year) + (year.length > 2 ? 0 : Number(year) < 70 ? 2000 : 1900);
  const real = new Date(Date.UTC(y, Number(month) - 1, Number(date)));
  const exists = real.getUTCMonth() === Number(month) - 1 && real.getUTCDate() === Number(date);
  return exists && y >= 1900 && y <= 2100 ? real.toISOString().slice(0, 10) : null;
}

/** "2026-01-31", "31/01/2026", "31.01.26", "01/31/2026", "20260131", "2026-01-31T10:00:00Z", "31-01-2026 10:22" → "YYYY-MM-DD"; null when it isn't a real date. A date that starts with its four-digit year reads the same in every format. */
export function parseDate(text: string, format: DateFormat): string | null {
  const clean = text.trim();
  const yearFirst = YEAR_FIRST.exec(clean);
  if (yearFirst) return day(yearFirst[1]!, yearFirst[2]!, yearFirst[3]!);
  const compact = /^\d{8}$/.test(clean);
  const cut = format === "ymd" ? 4 : 2;
  const parts = compact
    ? [clean.slice(0, cut), clean.slice(cut, cut + 2), clean.slice(cut + 2)]
    : YEAR_LAST.exec(clean)?.slice(1);
  if (!parts) return null;
  const [a, b, c] = parts as [string, string, string];
  if (format === "ymd") return day(a, b, c);
  return format === "dmy" ? day(c, b, a) : day(c, a, b);
}
