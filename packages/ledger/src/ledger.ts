import type { Overview } from "@otter/contracts/accounting";

import { openCore } from "./core.ts";
import { exportFunctions } from "./export.ts";
import { feedStore } from "./feed-store.ts";
import { proofFunctions } from "./proofs.ts";
import { recurringFunctions } from "./recurring.ts";
import { type Sql } from "./sql.ts";
import { ENTRIES, type LedgerOptions, UNCATEGORIZED, int } from "./store.ts";
import { tabFunctions } from "./tabs.ts";
import { transferFunctions } from "./transfers.ts";

/**
 * A workspace's ledger over any SQLite: the core (`core.ts`, over `store.ts`) with its parts,
 * each in its own file.
 */
export function openLedger(sql: Sql, options: LedgerOptions = {}) {
  const core = openCore(sql, options);
  const { accounts } = core;
  const owed = tabFunctions(core);
  const proof = proofFunctions(core);
  const feed = feedStore(core);
  const transfer = transferFunctions(core);
  const recurring = recurringFunctions(core);
  const exported = exportFunctions(core, owed.tabs);

  function overview(): Overview {
    const list = accounts();
    const balances = new Map<string, number>();
    for (const a of list)
      if (!a.archived) balances.set(a.currency, (balances.get(a.currency) ?? 0) + a.balanceMinor);
    return {
      accounts: list,
      balances: [...balances].map(([currency, balanceMinor]) => ({ currency, balanceMinor })),
      uncategorized: int(
        sql.all(`SELECT COUNT(*) AS n FROM ${ENTRIES} WHERE l.voided = 0 AND ${UNCATEGORIZED}`)[0]
          ?.n,
      ),
      transfersToPair: transfer.transferSuggestions().length,
      proofsToMatch: proof.proofs(true).length,
    };
  }

  return {
    seed: core.seed,
    overview,
    accounts: core.accounts,
    createAccount: core.createAccount,
    updateAccount: core.updateAccount,
    categories: core.categories,
    createCategory: core.createCategory,
    updateCategory: core.updateCategory,
    tabs: owed.tabs,
    createTab: owed.createTab,
    updateTab: owed.updateTab,
    entries: core.entries,
    entry: core.entry,
    createEntry: core.createEntry,
    amendEntry: core.amendEntry,
    removeEntry: core.removeEntry,
    annotate: core.annotate,
    previewImport: core.previewImport,
    importLines: core.importLines,
    imports: core.imports,
    history: core.history,
    changes: core.changes,
    undo: core.undo,
    proofs: proof.proofs,
    proof: proof.proof,
    addProof: proof.addProof,
    describeProof: proof.describeProof,
    proofMatches: proof.proofMatches,
    matchProofs: proof.matchProofs,
    removeProof: proof.removeProof,
    feeds: feed.feeds,
    feedAccess: feed.feedAccess,
    saveFeed: feed.saveFeed,
    feedSynced: feed.feedSynced,
    removeFeed: feed.removeFeed,
    accountByNumber: feed.accountByNumber,
    rules: core.rules,
    previewRule: core.previewRule,
    createRule: core.createRule,
    removeRule: core.removeRule,
    suggestedTransfers: transfer.suggestedTransfers,
    forecast: recurring.forecast,
    setRecurring: recurring.setRecurring,
    pairTransfers: transfer.pairTransfers,
    unpairTransfer: transfer.unpairTransfer,
    addCounterpart: transfer.addCounterpart,
    exportCsv: exported.exportCsv,
    exportAll: exported.exportAll,
  };
}

export type Ledger = ReturnType<typeof openLedger>;
