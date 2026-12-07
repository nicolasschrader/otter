import type { Actor, Forecast } from "@otter/contracts/accounting";

import type { Core } from "./core.ts";
import { project } from "./forecast.ts";
import { type Changed, ENTRIES, int, notFound, same, text } from "./store.ts";

/** The forecast over the booked lines, and the series the user said not to expect. */
export function recurringFunctions(core: Core) {
  const { sql, now, change, accounts, kinds } = core;

  function recurringState(id: string): { off: true; name: string } | null {
    const row = sql.all("SELECT name FROM ledger_recurring_off WHERE id = ?", id)[0];
    return row ? { off: true, name: String(row.name) } : null;
  }

  function applyRecurring(id: string, state: { off: true; name: string } | null): void {
    if (state)
      sql.run(
        "INSERT OR REPLACE INTO ledger_recurring_off (id, name) VALUES (?, ?)",
        id,
        state.name,
      );
    else sql.run("DELETE FROM ledger_recurring_off WHERE id = ?", id);
  }

  /** What recurs in the last two years of the ledger, and where it takes each account from today. */
  function forecast(days: number): Forecast {
    const today = new Date(now()).toISOString().slice(0, 10);
    const lines = sql
      .all(
        `SELECT l.id, l.account_id, l.booked_on, l.amount_minor, l.currency, l.description, l.counterparty,
           y.merchant, y.category_id,
           (SELECT p.account_id FROM ledger_lines p WHERE p.id = y.paired_with AND p.voided = 0) AS transfer_to
         FROM ${ENTRIES} WHERE l.voided = 0 AND l.booked_on BETWEEN date(?, '-800 days') AND ?
         ORDER BY l.booked_on, l.seq`,
        today,
        today,
      )
      .map((row) => ({
        id: String(row.id),
        accountId: String(row.account_id),
        bookedOn: String(row.booked_on),
        amountMinor: int(row.amount_minor),
        currency: String(row.currency),
        description: String(row.description),
        counterparty: text(row.counterparty),
        merchant: text(row.merchant),
        categoryId: text(row.category_id),
        transferTo: text(row.transfer_to),
      }));
    const off = new Set(
      sql.all("SELECT id FROM ledger_recurring_off").map((row) => String(row.id)),
    );
    return project(lines, accounts(), off, today, days);
  }

  /** Says a series the ledger found isn't one to expect (`off`), or that it is after all. */
  function setRecurring(actor: Actor, id: string, off: boolean): Changed<null> {
    const found = forecast(60).recurring.find((r) => r.id === id);
    const before = recurringState(id);
    if (!found && !before) throw notFound("That recurring payment");
    const name = found?.name ?? before!.name;
    return change(
      actor,
      () => (off ? `Stopped expecting ${name}` : `Expecting ${name} again`),
      (record) => {
        const after = off ? ({ off: true, name } as const) : null;
        if (same(before, after)) return null;
        applyRecurring(id, after);
        record("recurring", id, before, after);
        return null;
      },
    );
  }

  kinds.recurring = {
    state: recurringState,
    apply: (id, state) => applyRecurring(id, state as ReturnType<typeof recurringState>),
  };

  return {
    recurringState,
    applyRecurring,
    forecast,
    setRecurring,
  };
}
