const formats = new Map<string, Intl.NumberFormat>();

function format(currency: string, sign: "auto" | "exceptZero"): Intl.NumberFormat {
  const key = `${currency}:${sign}`;
  let found = formats.get(key);
  if (!found) {
    found = new Intl.NumberFormat(undefined, { style: "currency", currency, signDisplay: sign });
    formats.set(key, found);
  }
  return found;
}

/** How many digits a currency's minor unit is: 2 for the euro, 0 for the yen. */
export const minorDigits = (currency: string): number =>
  format(currency, "auto").resolvedOptions().maximumFractionDigits ?? 2;

/** An amount in minor units, as the reader's locale writes money. `signed`: money in says "+". */
export function formatMoney(minor: number, currency: string, signed = false): string {
  return format(currency, signed ? "exceptZero" : "auto").format(
    minor / 10 ** minorDigits(currency),
  );
}

/** What someone types for an amount ("12,50", "1 234.5", "-3") in minor units; null when it isn't one. */
export function parseMoney(text: string, currency: string): number | null {
  const digits = minorDigits(currency);
  const clean = text.replace(/[\s' ]/g, "").replace(/^\+/, "");
  const match = /^(-?)(\d*)(?:[.,](\d*))?$/.exec(
    // The last separator is the decimal one; any before it group thousands.
    clean.replace(/[.,](?=.*[.,])/g, ""),
  );
  if (!match || (!match[2] && !match[3])) return null;
  const fraction = (match[3] ?? "").padEnd(digits, "0");
  if (fraction.length > digits) return null;
  const minor = Number(`${match[2] || "0"}${fraction}`);
  return Number.isSafeInteger(minor) ? (match[1] ? -minor : minor) : null;
}

/** An amount as the field that edits it shows it: plain digits, no currency. */
export function editableMoney(minor: number, currency: string): string {
  const digits = minorDigits(currency);
  return (Math.abs(minor) / 10 ** digits).toFixed(digits);
}
