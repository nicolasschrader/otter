/**
 * Enable Banking (https://enablebanking.com/docs/api/reference/): the licensed provider the bank
 * connections go through. The server is its application: each request carries a JWT signed with
 * the application's private key. A user consents at their own bank, which sends them back with a
 * code; the session made from it reads that user's accounts until the consent ends. Read only:
 * this asks for balances and transactions, never payments.
 */

import type { Bank, ImportLine, PendingLine } from "@otter/contracts/accounting";
import { ConsentExpired, type BankProvider, type RemoteAccount } from "@otter/ledger";

const API = "https://api.enablebanking.com";
const TOKEN_SECONDS = 3600;
const MAX_PAGES = 200;

export type EnableBankingConfig = {
  appId: string;
  /** PEM, as Enable Banking's control panel gives it (PKCS#8) or OpenSSL writes it (PKCS#1). */
  privateKey: string;
  /** Where the bank sends the user back: registered with the application. */
  redirectUrl: string;
};

type Amount = { currency: string; amount: string };
type Party = { name?: string | null } | null;
type AccountId = { iban?: string | null } | null;

/** A transaction, as the API documents it. Only what's read here. */
type Transaction = {
  entry_reference?: string | null;
  transaction_amount: Amount;
  creditor?: Party;
  creditor_account?: AccountId;
  debtor?: Party;
  debtor_account?: AccountId;
  bank_transaction_code?: { description?: string | null } | null;
  credit_debit_indicator: "CRDT" | "DBIT";
  status: "BOOK" | "CNCL" | "HOLD" | "OTHR" | "PDNG" | "RJCT" | "SCHD";
  booking_date?: string | null;
  value_date?: string | null;
  transaction_date?: string | null;
  reference_number?: string | null;
  remittance_information?: string[] | null;
  exchange_rate?: { exchange_rate?: string | null; instructed_amount?: Amount | null } | null;
  merchant_category_code?: string | null;
  note?: string | null;
};

type AccountResource = {
  uid?: string | null;
  identification_hash: string;
  account_id?: AccountId;
  name?: string | null;
  product?: string | null;
  currency: string;
  cash_account_type: "CACC" | "CARD" | "CASH" | "LOAN" | "OTHR" | "SVGS";
};

type Aspsp = { name: string; country: string; logo: string; maximum_consent_validity: number };

const KINDS: Record<AccountResource["cash_account_type"], RemoteAccount["kind"]> = {
  CACC: "bank",
  CARD: "card",
  CASH: "bank",
  LOAN: "bank",
  OTHR: "bank",
  SVGS: "savings",
};

/** The consent is over, whatever the reason: the user gives it again. */
const ENDED = new Set([
  "EXPIRED_SESSION",
  "CLOSED_SESSION",
  "REVOKED_SESSION",
  "SESSION_DOES_NOT_EXIST",
  "ACCOUNT_DOES_NOT_EXIST",
]);

const base64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

function derLength(length: number): number[] {
  if (length < 128) return [length];
  const bytes: number[] = [];
  for (let rest = length; rest > 0; rest >>= 8) bytes.unshift(rest & 255);
  return [128 | bytes.length, ...bytes];
}

/** PKCS#1 ("RSA PRIVATE KEY") inside the PKCS#8 wrapper WebCrypto reads. */
function pkcs8(pkcs1: Uint8Array): Uint8Array {
  const rsa = [
    0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00,
  ];
  const key = [0x04, ...derLength(pkcs1.length), ...pkcs1];
  const body = [0x02, 0x01, 0x00, ...rsa, ...key];
  return new Uint8Array([0x30, ...derLength(body.length), ...body]);
}

async function signingKey(pem: string): Promise<CryptoKey> {
  const der = Uint8Array.from(atob(pem.replace(/-----[^-]+-----|\s/g, "")), (c) => c.charCodeAt(0));
  return crypto.subtle.importKey(
    "pkcs8",
    pem.includes("BEGIN RSA PRIVATE KEY") ? pkcs8(der) : der,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
}

/** A decimal as the API writes it ("-12.5") in minor units, without passing through a float. */
export function toMinor(amount: string, digits: number): number {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(amount.trim());
  if (!match) throw new Error(`The bank sent an amount that isn't a number: ${amount}`);
  const fraction = (match[3] ?? "").padEnd(digits, "0").slice(0, digits);
  const minor = Number(`${match[2]}${fraction}`);
  return match[1] ? -minor : minor;
}

const words = (value: string | null | undefined, max: number) =>
  value?.replace(/\s+/g, " ").trim().slice(0, max) || null;

/** What the line is, in the bank's words: what was written with it, else its kind, else who. */
const describe = (t: Transaction) =>
  words(t.remittance_information?.join(" "), 1000) ??
  words(t.bank_transaction_code?.description, 1000) ??
  words((t.credit_debit_indicator === "DBIT" ? t.creditor : t.debtor)?.name, 200) ??
  "No description";

function toLine(t: Transaction, digits: number): ImportLine | null {
  const bookedOn = t.booking_date ?? t.value_date ?? t.transaction_date;
  if (!bookedOn) return null;
  const out = t.credit_debit_indicator === "DBIT";
  const amount = Math.abs(toMinor(t.transaction_amount.amount, digits));
  const other = out ? t.creditor : t.debtor;
  const account = out ? t.creditor_account : t.debtor_account;
  const said = words(t.remittance_information?.join(" "), 1000);
  const counterparty = words(other?.name, 200);
  const original = t.exchange_rate?.instructed_amount;
  const raw = Object.entries({
    "Entry reference": t.entry_reference,
    "Booking date": t.booking_date,
    "Value date": t.value_date,
    "Transaction date": t.transaction_date,
    Amount: `${out ? "-" : ""}${t.transaction_amount.amount} ${t.transaction_amount.currency}`,
    "Original amount": original ? `${original.amount} ${original.currency}` : null,
    "Exchange rate": t.exchange_rate?.exchange_rate,
    Remittance: said,
    "Bank's code": t.bank_transaction_code?.description,
    "Merchant category": t.merchant_category_code,
    Note: t.note,
  }).flatMap(([key, value]) => (value ? [[key, value.slice(0, 2000)] as const] : []));
  return {
    bookedOn,
    valueOn: t.value_date ?? null,
    amountMinor: out ? -amount : amount,
    description: describe(t),
    counterparty,
    counterpartyAccount: words(account?.iban, 64),
    reference: words(t.reference_number, 200),
    // The one id the API says stays the same for an account, whenever its lines are read.
    externalId: words(t.entry_reference, 200),
    raw: Object.fromEntries(raw),
  };
}

export function enableBanking(config: EnableBankingConfig): BankProvider {
  let key: Promise<CryptoKey> | null = null;
  let token: { value: string; until: number } | null = null;
  const aspsps = new Map<string, Promise<Aspsp[]>>();

  async function bearer(): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    if (token && token.until > now + 60) return token.value;
    const part = (value: object) => base64url(new TextEncoder().encode(JSON.stringify(value)));
    const signed = `${part({ typ: "JWT", alg: "RS256", kid: config.appId })}.${part({
      iss: "enablebanking.com",
      aud: "api.enablebanking.com",
      iat: now,
      exp: now + TOKEN_SECONDS,
    })}`;
    const signature = await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      await (key ??= signingKey(config.privateKey)),
      new TextEncoder().encode(signed),
    );
    token = {
      value: `${signed}.${base64url(new Uint8Array(signature))}`,
      until: now + TOKEN_SECONDS,
    };
    return token.value;
  }

  async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await fetch(`${API}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${await bearer()}`,
        accept: "application/json",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    }).catch(() => {
      throw new Error("The bank connection service couldn't be reached. It'll be tried again.");
    });
    if (response.ok) return (await response.json()) as T;
    const failure = (await response.json().catch(() => null)) as {
      message?: string;
      error?: string;
    } | null;
    if (failure?.error && ENDED.has(failure.error))
      throw new ConsentExpired("Your bank's permission has ended. Connect it again.");
    if (failure?.error === "ASPSP_RATE_LIMIT_EXCEEDED")
      throw new Error("Your bank allows only a few syncs a day. It'll be tried again later.");
    throw new Error(
      failure?.message
        ? `The bank connection failed: ${failure.message}`
        : `The bank connection failed (${response.status}).`,
    );
  }

  const banksOf = (country: string) => {
    let found = aspsps.get(country);
    if (!found) {
      found = request<{ aspsps: Aspsp[] }>("GET", `/aspsps?country=${country}`).then(
        (r) => r.aspsps,
      );
      aspsps.set(country, found);
      found.catch(() => aspsps.delete(country));
    }
    return found;
  };

  return {
    async banks(country): Promise<Bank[]> {
      return (await banksOf(country)).map(({ name, logo }) => ({
        name,
        country,
        logo: logo || null,
      }));
    },

    async startConsent({ bank, state, validUntil, business }) {
      const longest = (await banksOf(bank.country)).find(
        (a) => a.name === bank.name,
      )?.maximum_consent_validity;
      // A bank refuses a consent asked for longer than it gives.
      const until = longest
        ? Math.min(validUntil.getTime(), Date.now() + longest * 1000)
        : validUntil.getTime();
      const { url } = await request<{ url: string }>("POST", "/auth", {
        access: { valid_until: new Date(until - 60_000).toISOString() },
        aspsp: bank,
        state,
        redirect_url: config.redirectUrl,
        psu_type: business ? "business" : "personal",
      });
      return { url };
    },

    async finishConsent(code) {
      const session = await request<{
        session_id: string;
        accounts: AccountResource[];
        access: { valid_until: string };
      }>("POST", "/sessions", { code });
      return {
        session: session.session_id,
        validUntil: Date.parse(session.access.valid_until),
        accounts: session.accounts.flatMap((a) =>
          a.uid
            ? [
                {
                  uid: a.uid,
                  hash: a.identification_hash,
                  iban: a.account_id?.iban ?? null,
                  name: words(a.name ?? a.product, 120),
                  currency: a.currency,
                  kind: KINDS[a.cash_account_type] ?? "bank",
                },
              ]
            : [],
        ),
      };
    },

    async lines({ account, from, first, digits }) {
      const booked: ImportLine[] = [];
      const pending: PendingLine[] = [];
      let next: string | null = null;
      for (let page = 0; page < MAX_PAGES; page++) {
        const query = new URLSearchParams({ date_from: from });
        // The first time, as far back as the bank gives.
        if (first) query.set("strategy", "longest");
        if (next) query.set("continuation_key", next);
        const answer: { transactions: Transaction[]; continuation_key?: string | null } =
          await request("GET", `/accounts/${encodeURIComponent(account)}/transactions?${query}`);
        for (const t of answer.transactions) {
          const line = toLine(t, digits);
          if (t.status === "BOOK" && line) booked.push(line);
          else if (t.status === "PDNG" || t.status === "HOLD")
            pending.push({
              bookedOn: line?.bookedOn ?? null,
              amountMinor:
                (t.credit_debit_indicator === "DBIT" ? -1 : 1) *
                Math.abs(toMinor(t.transaction_amount.amount, digits)),
              currency: t.transaction_amount.currency,
              description: describe(t),
            });
        }
        next = answer.continuation_key ?? null;
        if (!next) break;
      }
      return { booked, pending };
    },

    async endConsent(session) {
      await request("DELETE", `/sessions/${encodeURIComponent(session)}`);
    },
  };
}
