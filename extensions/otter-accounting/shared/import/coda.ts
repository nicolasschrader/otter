import type { ImportLine } from "@otter/contracts/accounting";

import { minorDigits } from "../money.ts";
import { parseAmount, parseDate } from "./mapping.ts";

export type CodaStatement = {
  iban: string | null;
  currency: string | null;
  holder: string | null;
  openingMinor: number | null;
  closingMinor: number | null;
  lines: ImportLine[];
};

type Movement = {
  sequence: string;
  detail: string;
  bankReference: string;
  amountMinor: number;
  bookedOn: string;
  valueOn: string | null;
  code: string;
  structured: boolean;
  communication: string;
  customerReference: string;
  bic: string;
  account: string;
  name: string;
  information: string;
};

const WIDTH = 128;

/** Positions as the standard counts them: from 1, both ends included. */
const at = (record: string, from: number, to: number) => record.slice(from - 1, to);

const flat = (text: string) => text.replace(/\s+/g, " ").trim();

const malformed = (line: number, why: string) =>
  new Error(`Line ${line + 1} of this CODA file ${why}.`);

const date = (ddmmyy: string) =>
  parseDate(`${ddmmyy.slice(0, 2)}/${ddmmyy.slice(2, 4)}/${ddmmyy.slice(4)}`, "dmy");

/** A sign (0: credit, 1: debit) and the fifteen figures after it, the last three decimals. */
function amount(record: string, sign: number, digits: number): number | null {
  const figures = at(record, sign + 1, sign + 15);
  if (!/^[01]$/.test(record[sign - 1]!) || !/^\d{15}$/.test(figures)) return null;
  const minor = parseAmount(`${figures.slice(0, 12)}.${figures.slice(12)}`, ".", digits);
  return minor && record[sign - 1] === "1" ? -minor : minor;
}

function belgianIban(number: string): string | null {
  if (!/^\d{12}$/.test(number)) return null;
  const rest = [...`${number}111400`].reduce((sum, digit) => (sum * 10 + Number(digit)) % 97, 0);
  return `BE${String(98 - rest).padStart(2, "0")}${number}`;
}

/** Record 1's account: where the number and the currency sit depends on its structure code. */
function account(record: string): Pick<CodaStatement, "iban" | "currency"> {
  const structure = record[1];
  const currency = structure === "0" ? at(record, 19, 21) : at(record, 40, 42);
  const iban =
    structure === "0"
      ? belgianIban(at(record, 6, 17))
      : structure === "2"
        ? at(record, 6, 36).trim()
        : structure === "3"
          ? at(record, 6, 39).trim()
          : null;
  return { iban: iban || null, currency: /^[A-Z]{3}$/.test(currency) ? currency : null };
}

function line(movement: Movement): ImportLine {
  const type = movement.structured ? movement.communication.slice(0, 3) : "";
  const body = flat(movement.communication.slice(3));
  const structured =
    type === "101" && /^\d{12}/.test(body)
      ? `+++${body.slice(0, 3)}/${body.slice(3, 7)}/${body.slice(7, 12)}+++`
      : body;
  const free = movement.structured ? "" : flat(movement.communication);
  const reference = ["100", "101", "102"].includes(type)
    ? structured
    : movement.customerReference === "NOTPROVIDED"
      ? ""
      : movement.customerReference;
  const information = flat(movement.information);
  const raw = Object.entries({
    "Bank reference": movement.bankReference,
    "Transaction code": movement.code,
    Communication: flat(movement.communication),
    "Customer reference": movement.customerReference,
    "Counterparty BIC": movement.bic,
    Information: information.slice(0, 2000),
  }).filter(([, value]) => value);
  return {
    bookedOn: movement.bookedOn,
    valueOn: movement.valueOn,
    amountMinor: movement.amountMinor,
    description: (free || movement.name || (type && structured) || information).slice(0, 1000),
    counterparty: movement.name || null,
    counterpartyAccount: movement.account || null,
    reference: reference || null,
    externalId: /[^0 ]/.test(movement.bankReference)
      ? movement.bankReference + (movement.detail === "0000" ? "" : `/${movement.detail}`)
      : null,
    raw: Object.fromEntries(raw),
  };
}

function lines(movements: Movement[]): ImportLine[] {
  const bySequence = new Map<string, Movement[]>();
  for (const movement of movements) {
    bySequence.set(movement.sequence, [...(bySequence.get(movement.sequence) ?? []), movement]);
  }
  return [...bySequence.values()].flatMap((group) => {
    const whole = group[0]!;
    // A movement's details follow it under its sequence number; a type 7 detail has details
    // of its own, of type 9.
    const details = group.filter((movement, index) => {
      const next = group[index + 1];
      const detailed =
        movement.detail === "0000" || (movement.code[0] === "7" && next?.code[0] === "9");
      return !next || !detailed;
    });
    const sum = details.reduce((total, movement) => total + movement.amountMinor, 0);
    // Details that don't add up to their movement only describe it: the movement is the line.
    return (whole.detail === "0000" && sum !== whole.amountMinor ? [whole] : details).map(line);
  });
}

export function isCoda(text: string): boolean {
  const first = text.trimStart().split(/\r?\n/, 1)[0]!;
  return first.length === WIDTH && /^0{5}\d{6}/.test(first) && first[WIDTH - 1] === "2";
}

/** Every statement in the file (a file may hold several, each from a 0 record to a 9). Throws an Error with a plain sentence when the file is malformed. */
export function parseCoda(text: string): CodaStatement[] {
  const statements: CodaStatement[] = [];
  let statement: Omit<CodaStatement, "lines"> | null = null;
  let movements: Movement[] = [];
  let movement: Movement | null = null;
  let digits = 2;
  for (const [index, written] of text.split(/\r?\n/).entries()) {
    if (!written.trim()) continue;
    if (written.length > WIDTH) throw malformed(index, "is longer than a record's 128 characters");
    const record = written.padEnd(WIDTH);
    const kind = /[23]/.test(record[0]!) ? record.slice(0, 2) : record[0]!;
    const money = (sign: number) => {
      const minor = amount(record, sign, digits);
      if (minor === null) throw malformed(index, "has an amount that isn't a number");
      return minor;
    };
    if (kind === "0") {
      if (statement) throw malformed(index, "starts a statement before the last one ended");
      statement = {
        iban: null,
        currency: null,
        holder: null,
        openingMinor: null,
        closingMinor: null,
      };
      movements = [];
      movement = null;
      digits = 2;
      continue;
    }
    if (!statement) throw malformed(index, "comes before its statement's header");
    if (/^(22|23|3\d)$/.test(kind) && !movement) {
      throw malformed(index, "continues a movement that isn't there");
    }
    switch (kind) {
      case "1":
        Object.assign(statement, account(record));
        digits = statement.currency ? minorDigits(statement.currency) : 2;
        statement.openingMinor = money(43);
        statement.holder = at(record, 65, 90).trim() || null;
        break;
      case "21": {
        const valueOn = date(at(record, 48, 53));
        const bookedOn = date(at(record, 116, 121)) ?? valueOn;
        if (!bookedOn) throw malformed(index, "has a movement without a date");
        movement = {
          sequence: at(record, 3, 6),
          detail: at(record, 7, 10),
          bankReference: at(record, 11, 31).trim(),
          amountMinor: money(32),
          bookedOn,
          valueOn,
          code: at(record, 54, 61),
          structured: record[61] === "1",
          communication: at(record, 63, 115),
          customerReference: "",
          bic: "",
          account: "",
          name: "",
          information: "",
        };
        movements.push(movement);
        break;
      }
      case "22":
        movement!.communication += at(record, 11, 63);
        movement!.customerReference = at(record, 64, 98).trim();
        movement!.bic = at(record, 99, 109).trim();
        break;
      case "23":
        movement!.account = at(record, 11, 44).trim().split(/\s+/)[0]!.slice(0, 64);
        movement!.name = at(record, 48, 82).trim();
        movement!.communication += at(record, 83, 125);
        break;
      case "31": {
        const structured = record[39] === "1";
        // Structured information of type 001 is the counterparty: its name, then its address.
        if (structured && at(record, 41, 43) === "001")
          movement!.name ||= at(record, 44, 113).trim();
        movement!.information += at(record, structured ? 44 : 41, 113);
        break;
      }
      case "32":
        movement!.information += at(record, 11, 115);
        break;
      case "33":
        movement!.information += at(record, 11, 100);
        break;
      case "4":
        break;
      case "8":
        statement.closingMinor = money(42);
        break;
      case "9":
        statements.push({ ...statement, lines: lines(movements) });
        statement = null;
        break;
      default:
        throw malformed(index, "isn't a record CODA has");
    }
  }
  if (statement) throw new Error("This CODA file ends before its statement does.");
  if (!statements.length) throw new Error("This file holds no CODA statement.");
  return statements;
}
