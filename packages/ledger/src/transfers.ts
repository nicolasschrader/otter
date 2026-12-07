import type { Actor, Entry, TransferSuggestion } from "@otter/contracts/accounting";

import type { Core } from "./core.ts";
import { type Changed, invalid, notFound, paired } from "./store.ts";

/** Transfers: the two sides of money moved between the workspace's own accounts. */
export function transferFunctions(core: Core) {
  const {
    sql,
    newId,
    change,
    accountState,
    lineState,
    insertLine,
    toEntries,
    entriesById,
    entryRow,
    usable,
    setPair,
  } = core;

  /**
   * Money out of one account and the same into another within three days, neither paired yet:
   * what looks like one transfer. Only where each side has one such match.
   */
  function transferSuggestions(): { out: string; in: string }[] {
    const rows = sql.all(
      `SELECT a.id AS out_id, b.id AS in_id FROM ledger_lines a
       JOIN ledger_layer ya ON ya.line_id = a.id
       JOIN ledger_lines b ON b.amount_minor = -a.amount_minor AND b.currency = a.currency
         AND b.account_id <> a.account_id AND b.voided = 0
         AND b.booked_on BETWEEN date(a.booked_on, '-3 days') AND date(a.booked_on, '+3 days')
       JOIN ledger_layer yb ON yb.line_id = b.id
       WHERE a.voided = 0 AND a.amount_minor < 0 AND NOT ${paired("ya")} AND NOT ${paired("yb")}
       ORDER BY a.booked_on DESC, a.seq DESC LIMIT 2000`,
    );
    const times = new Map<string, number>();
    for (const row of rows)
      for (const id of [row.out_id, row.in_id])
        times.set(String(id), (times.get(String(id)) ?? 0) + 1);
    return rows
      .filter((row) => times.get(String(row.out_id)) === 1 && times.get(String(row.in_id)) === 1)
      .map((row) => ({ out: String(row.out_id), in: String(row.in_id) }));
  }

  function suggestedTransfers(): TransferSuggestion[] {
    const pairs = transferSuggestions().slice(0, 200);
    const found = entriesById(pairs.flatMap((p) => [p.out, p.in]));
    return pairs.map((p) => ({ out: found.get(p.out)!, in: found.get(p.in)! }));
  }

  /** Pairs entries as transfers: each two in different accounts, one out and the same in. */
  function pairTransfers(
    actor: Actor,
    pairs: readonly (readonly [string, string])[],
  ): Changed<{ paired: number }> {
    const found = entriesById(pairs.flat());
    const taken = new Set<string>();
    for (const [a, b] of pairs) {
      const one = found.get(a);
      const other = found.get(b);
      if (!one || !other) throw notFound("The entry");
      if (one.pairedWith || other.pairedWith || taken.has(a) || taken.has(b) || a === b)
        throw invalid("An entry is one side of one transfer.");
      if (one.accountId === other.accountId) throw invalid("A transfer is between two accounts.");
      const same = one.currency === other.currency;
      if (
        same ? one.amountMinor + other.amountMinor !== 0 : one.amountMinor * other.amountMinor >= 0
      )
        throw invalid("A transfer leaves one account as it arrives in the other.");
      taken.add(a).add(b);
    }
    return change(
      actor,
      () => (pairs.length === 1 ? "Paired a transfer" : `Paired ${pairs.length} transfers`),
      (record) => {
        for (const [a, b] of pairs) setPair(record, a, b, b, a);
        return { paired: pairs.length };
      },
    );
  }

  function unpairTransfer(actor: Actor, id: string): Changed<null> {
    const other = toEntries([entryRow(id)])[0]!.pairedWith;
    if (!other) throw invalid("That entry isn't part of a transfer.");
    return change(
      actor,
      () => "Unpaired a transfer",
      (record) => {
        setPair(record, id, null, other, null);
        return null;
      },
    );
  }

  /**
   * The other side of an entry, in an account that has no statement to hold it: the cash an ATM
   * withdrawal put in the wallet. Added by hand there and paired, as one change.
   */
  function addCounterpart(actor: Actor, entryId: string, accountId: string): Changed<Entry> {
    const entry = toEntries([entryRow(entryId)])[0]!;
    if (entry.pairedWith) throw invalid("An entry is one side of one transfer.");
    const from = accountState(entry.accountId)!;
    const to = usable(accountId);
    if (accountId === entry.accountId) throw invalid("A transfer is between two accounts.");
    if (to.currency !== entry.currency)
      throw invalid(`${to.name} is in ${to.currency}: add its side by hand, then pair them.`);
    return change(
      actor,
      () => `Recorded a transfer ${entry.amountMinor < 0 ? "to" : "from"} ${to.name}`,
      (record) => {
        const id = newId();
        insertLine(
          {
            id,
            accountId,
            currency: to.currency,
            bookedOn: entry.bookedOn,
            valueOn: null,
            amountMinor: -entry.amountMinor,
            description: `${entry.amountMinor < 0 ? "From" : "To"} ${from.name}`,
            counterparty: null,
            counterpartyAccount: null,
            reference: null,
            externalId: null,
            raw: null,
            source: "manual",
            importId: null,
            key: null,
          },
          { categoryId: null, note: "" },
        );
        record("line", id, null, lineState(id));
        setPair(record, entryId, id, id, entryId);
        return toEntries([entryRow(id)])[0]!;
      },
    );
  }

  return {
    transferSuggestions,
    suggestedTransfers,
    pairTransfers,
    unpairTransfer,
    addCounterpart,
  };
}
