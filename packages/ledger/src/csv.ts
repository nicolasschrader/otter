/** A cell of text, or a number written as it is (an amount keeps its minus). */
export type Cell = string | { number: string };

/**
 * RFC 4180, for a spreadsheet to open. A statement's text is someone else's: a cell a
 * spreadsheet would run as a formula is written as text.
 */
export function csv(header: readonly string[], rows: readonly (readonly Cell[])[]): string {
  const cell = (value: Cell) => {
    if (typeof value !== "string") return value.number;
    const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
    return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  return [header, ...rows].map((row) => row.map(cell).join(",")).join("\r\n") + "\r\n";
}

const digits = new Map<string, number>();

/** How many digits a currency's minor unit is: 2 for the euro, 0 for the yen. */
export function minorDigits(currency: string): number {
  let found = digits.get(currency);
  if (found === undefined) {
    try {
      found =
        new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions()
          .maximumFractionDigits ?? 2;
    } catch {
      found = 2;
    }
    digits.set(currency, found);
  }
  return found;
}

/** An amount in minor units as a plain decimal: -1250 in EUR is "-12.50". */
export function decimal(minor: number, currency: string): string {
  const places = minorDigits(currency);
  const whole = Math.abs(minor)
    .toString()
    .padStart(places + 1, "0");
  const at = whole.length - places;
  return `${minor < 0 ? "-" : ""}${whole.slice(0, at)}${places ? `.${whole.slice(at)}` : ""}`;
}
