import type {
  Account,
  Actor,
  Batch,
  Category,
  Change,
  CurrencyTotal,
  Entry,
  EntryDetail,
  EntryList,
  Import,
  ImportPreview,
  ProofMark,
  Rule,
  RuleMatch,
  RulePreview,
  WorkspaceKind,
} from "@otter/contracts/accounting";

import { DEFAULT_CATEGORIES } from "./categories.ts";
import { meta, setMeta, type Sql, type SqlRow, type SqlValue } from "./sql.ts";
import {
  type AccountPatch,
  type AccountState,
  type Annotation,
  type CategoryPatch,
  type CategoryState,
  type Changed,
  ENTRIES,
  ENTRY_COLUMNS,
  type EntryPatch,
  type Filter,
  type ImportInput,
  type Kind,
  type LayerState,
  type LedgerOptions,
  type Line,
  type LineState,
  type NewAccount,
  type NewCategory,
  type NewEntry,
  type NewRule,
  PAIRED,
  PROVEN,
  type Query,
  type Recorder,
  type RuleState,
  type TabState,
  SORTS,
  UNCATEGORIZED,
  chunks,
  conflict,
  fingerprint,
  int,
  invalid,
  notFound,
  openStore,
  same,
  squash,
  text,
} from "./store.ts";

/**
 * The ledger itself over its store: accounts, categories, entries and what is decided about them,
 * rules, imports, history and undo. Its other parts (proofs, transfers, money owed, bank feeds,
 * the forecast, exports) are built on what this returns.
 */
export function openCore(sql: Sql, options: LedgerOptions = {}) {
  const store = openStore(sql, options);
  const {
    now,
    newId,
    change,
    accountState,
    applyAccount,
    categoryState,
    applyCategory,
    lineRow,
    lineState,
    applyLine,
    importState,
    splitsOf,
    layerState,
    proofsOf,
    applyLayer,
    read,
    apply,
    insertLine,
    kinds,
  } = store;

  function toAccount(row: SqlRow): Account {
    return {
      id: String(row.id),
      name: String(row.name),
      kind: row.kind as Account["kind"],
      currency: String(row.currency),
      institution: text(row.institution),
      number: text(row.number),
      openingMinor: int(row.opening_minor),
      archived: row.archived === 1,
      balanceMinor: int(row.opening_minor) + int(row.total),
      entryCount: int(row.entries),
      lastBookedOn: text(row.last),
    };
  }

  function accounts(): Account[] {
    return sql
      .all(
        `SELECT a.*, t.total, t.entries, t.last FROM ledger_accounts a
         LEFT JOIN (
           SELECT account_id, SUM(amount_minor) AS total, COUNT(*) AS entries, MAX(booked_on) AS last
           FROM ledger_lines WHERE voided = 0 GROUP BY account_id
         ) t ON t.account_id = a.id
         WHERE a.removed = 0 ORDER BY a.archived, a.position`,
      )
      .map(toAccount);
  }

  const account = (id: string) => {
    const found = accounts().find((a) => a.id === id);
    if (!found) throw notFound("The account");
    return found;
  };

  function createAccount(actor: Actor, input: NewAccount): Changed<Account> {
    return change(
      actor,
      (a) => `Added the account ${a.name}`,
      (record) => {
        const id = newId();
        const state: AccountState = { ...input, archived: false };
        applyAccount(id, state);
        record("account", id, null, state);
        return account(id);
      },
    );
  }

  function updateAccount(actor: Actor, id: string, patch: AccountPatch): Changed<Account> {
    const before = accountState(id);
    if (!before) throw notFound("The account");
    const after = { ...before, ...patch };
    return change(
      actor,
      () =>
        patch.archived === undefined || patch.archived === before.archived
          ? `Edited the account ${after.name}`
          : `${patch.archived ? "Archived" : "Restored"} the account ${after.name}`,
      (record) => {
        if (same(before, after)) return account(id);
        applyAccount(id, after);
        record("account", id, before, after);
        return account(id);
      },
    );
  }

  function categories(): Category[] {
    return sql
      .all("SELECT * FROM ledger_categories WHERE removed = 0 ORDER BY archived, position")
      .map((row) => ({
        id: String(row.id),
        parentId: text(row.parent_id),
        name: String(row.name),
        kind: row.kind as Category["kind"],
        archived: row.archived === 1,
      }));
  }

  const category = (id: string) => {
    const found = categoryState(id);
    if (!found) throw notFound("The category");
    return { id, ...found };
  };

  /** Two levels: a category, and its subcategories, which are its kind. */
  function parentOf(parentId: string | null, self?: string): CategoryState | null {
    if (!parentId) return null;
    const parent = categoryState(parentId);
    if (!parent || parentId === self) throw invalid("Choose another parent category.");
    if (parent.parentId) throw invalid("A subcategory can't have subcategories of its own.");
    return parent;
  }

  function createCategory(actor: Actor, input: NewCategory): Changed<Category> {
    const parent = parentOf(input.parentId);
    return change(
      actor,
      (c) => `Added the category ${c.name}`,
      (record) => {
        const id = newId();
        const state: CategoryState = {
          parentId: input.parentId,
          name: input.name,
          kind: parent?.kind ?? input.kind,
          archived: false,
        };
        applyCategory(id, state);
        record("category", id, null, state);
        return { id, ...state };
      },
    );
  }

  function updateCategory(actor: Actor, id: string, patch: CategoryPatch): Changed<Category> {
    const before = categoryState(id);
    if (!before) throw notFound("The category");
    const after = { ...before, ...patch };
    if (patch.parentId !== undefined && patch.parentId !== before.parentId) {
      const parent = parentOf(patch.parentId, id);
      if (
        parent &&
        sql.all(
          "SELECT 1 FROM ledger_categories WHERE parent_id = ? AND removed = 0 LIMIT 1",
          id,
        )[0]
      )
        throw invalid("A category with subcategories can't become one.");
      if (parent) after.kind = parent.kind;
    }
    return change(
      actor,
      () => `Edited the category ${after.name}`,
      (record) => {
        if (same(before, after)) return { id, ...before };
        applyCategory(id, after);
        record("category", id, before, after);
        return { id, ...after };
      },
    );
  }

  /** A new workspace's categories, once. */
  function seed(kind: WorkspaceKind): void {
    if (meta(sql, "seeded")) return;
    sql.atomic(() => {
      for (const top of DEFAULT_CATEGORIES[kind]) {
        const id = newId();
        applyCategory(id, { parentId: null, name: top.name, kind: top.kind, archived: false });
        for (const name of top.children ?? [])
          applyCategory(newId(), { parentId: id, name, kind: top.kind, archived: false });
      }
      setMeta(sql, "seeded", "1");
    });
  }

  function toEntries(rows: readonly SqlRow[]): Entry[] {
    const splits = splitsOf(rows.map((row) => String(row.id)));
    const proofs = proofsOf(rows.map((row) => String(row.id)));
    return rows.map((row) => ({
      id: String(row.id),
      accountId: String(row.account_id),
      bookedOn: String(row.booked_on),
      valueOn: text(row.value_on),
      amountMinor: int(row.amount_minor),
      currency: String(row.currency),
      description: String(row.description),
      counterparty: text(row.counterparty),
      counterpartyAccount: text(row.counterparty_account),
      reference: text(row.reference),
      source: row.source as Entry["source"],
      importId: text(row.import_id),
      merchant: text(row.merchant),
      categoryId: text(row.category_id),
      splits: splits.get(String(row.id)) ?? [],
      note: String(row.note),
      tags: JSON.parse(String(row.tags)) as string[],
      pairedWith: text(row.paired_with),
      ruleId: text(row.rule_id),
      proofIds: proofs.get(String(row.id)) ?? [],
      proofMark: text(row.proof_mark) as ProofMark | null,
      tabId: text(row.tab_id),
    }));
  }

  function entriesById(ids: readonly string[]): Map<string, Entry> {
    const found = new Map<string, Entry>();
    for (const some of chunks(ids, 90))
      for (const entry of toEntries(
        sql.all(
          `SELECT ${ENTRY_COLUMNS} FROM ${ENTRIES} WHERE l.voided = 0 AND l.id IN (${some.map(() => "?").join(", ")})`,
          ...some,
        ),
      ))
        found.set(entry.id, entry);
    return found;
  }

  function filterSql(filter: Partial<Filter>): { cte: string; where: string; params: SqlValue[] } {
    const where = ["l.voided = 0"];
    const params: SqlValue[] = [];
    let cte = "";
    // Bound first: its `?` comes before the WHERE's in the statement.
    if (filter.category && filter.category !== "none") {
      cte = `WITH RECURSIVE tree (id) AS (
        SELECT ? UNION ALL
        SELECT c.id FROM ledger_categories c JOIN tree t ON c.parent_id = t.id
      ) `;
      params.push(filter.category);
      where.push(
        `(y.category_id IN (SELECT id FROM tree) OR EXISTS (
           SELECT 1 FROM ledger_splits s WHERE s.line_id = l.id AND s.category_id IN (SELECT id FROM tree)))`,
      );
    }
    if (filter.category === "none") where.push(UNCATEGORIZED);
    if (filter.tab) {
      where.push("y.tab_id = ?");
      params.push(filter.tab);
    }
    if (filter.transfers) where.push(`${filter.transfers === "hide" ? "NOT " : ""}${PAIRED}`);
    if (filter.proof === "attached") where.push(PROVEN);
    if (filter.proof === "missing") where.push(`y.proof_mark = 'missing' AND NOT ${PROVEN}`);
    if (filter.proof === "none") where.push(`y.proof_mark IS NULL AND NOT ${PROVEN}`);
    const add = (condition: string, ...values: SqlValue[]) => {
      where.push(condition);
      params.push(...values);
    };
    if (filter.account) add("l.account_id = ?", filter.account);
    if (filter.from) add("l.booked_on >= ?", filter.from);
    if (filter.to) add("l.booked_on <= ?", filter.to);
    if (filter.min !== undefined) add("l.amount_minor >= ?", filter.min);
    if (filter.max !== undefined) add("l.amount_minor <= ?", filter.max);
    if (filter.direction) where.push(`l.amount_minor ${filter.direction === "in" ? ">" : "<"} 0`);
    if (filter.source) add("l.source = ?", filter.source);
    if (filter.tag) add("EXISTS (SELECT 1 FROM json_each(y.tags) WHERE value = ?)", filter.tag);
    for (const term of squash(filter.q ?? "")
      .split(" ")
      .filter(Boolean)
      .slice(0, 8)) {
      const like = `%${term.replace(/[\\%_]/g, "\\$&")}%`;
      const amount = /^\d+(?:[.,]\d{1,2})?$/.test(term)
        ? Math.round(Number(term.replace(",", ".")) * 100)
        : null;
      if (amount === null) add("y.search LIKE ? ESCAPE '\\'", like);
      else add("(y.search LIKE ? ESCAPE '\\' OR ABS(l.amount_minor) = ?)", like, amount);
    }
    return { cte, where: where.join(" AND "), params };
  }

  function totals(filter: Partial<Filter>): CurrencyTotal[] {
    const { cte, where, params } = filterSql(filter);
    return sql
      .all(
        `${cte}SELECT l.currency AS currency, COUNT(*) AS count,
           COALESCE(SUM(CASE WHEN l.amount_minor > 0 AND NOT ${PAIRED} THEN l.amount_minor END), 0) AS in_minor,
           COALESCE(SUM(CASE WHEN l.amount_minor < 0 AND NOT ${PAIRED} THEN l.amount_minor END), 0) AS out_minor,
           COALESCE(SUM(${PAIRED}), 0) AS transfers
         FROM ${ENTRIES} WHERE ${where} GROUP BY l.currency ORDER BY count DESC`,
        ...params,
      )
      .map((row) => ({
        currency: String(row.currency),
        count: int(row.count),
        inMinor: int(row.in_minor),
        outMinor: int(row.out_minor),
        transfers: int(row.transfers),
      }));
  }

  function entries(query: Query): EntryList {
    const { cte, where, params } = filterSql(query);
    const { column, descending } = SORTS[query.sort];
    const direction = descending ? "DESC" : "ASC";
    let page = where;
    const pageParams = [...params];
    if (query.cursor) {
      const at = query.cursor.lastIndexOf("~");
      const seq = Number(query.cursor.slice(at + 1));
      const raw = query.cursor.slice(0, at);
      const key = column === "l.amount_minor" ? Number(raw) : raw;
      if (at < 0 || !Number.isInteger(seq) || (typeof key === "number" && !Number.isInteger(key)))
        throw invalid("That page is no longer there.");
      const past = descending ? "<" : ">";
      page += ` AND (${column} ${past} ? OR (${column} = ? AND l.seq ${past} ?))`;
      pageParams.push(key, key, seq);
    }
    const rows = sql.all(
      `${cte}SELECT ${ENTRY_COLUMNS} FROM ${ENTRIES} WHERE ${page}
       ORDER BY ${column} ${direction}, l.seq ${direction} LIMIT ?`,
      ...pageParams,
      query.limit + 1,
    );
    const shown = rows.slice(0, query.limit);
    const last = shown.at(-1);
    return {
      data: toEntries(shown),
      pagination: {
        nextCursor:
          rows.length > query.limit && last
            ? `${column === "l.amount_minor" ? last.amount_minor : last.booked_on}~${last.seq}`
            : null,
      },
      totals: totals(query),
    };
  }

  function toChange(row: SqlRow): Change {
    return {
      seq: int(row.seq),
      batch: String(row.batch),
      at: new Date(int(row.at)).toISOString(),
      actor: { id: String(row.actor_id), name: String(row.actor_name) },
      kind: row.kind as Kind,
      target: String(row.target),
      before: row.before === null ? null : JSON.parse(String(row.before)),
      after: row.after === null ? null : JSON.parse(String(row.after)),
      undoes: text(row.undoes),
    };
  }

  const CHANGES =
    "SELECT c.*, b.at, b.actor_id, b.actor_name, b.undoes FROM ledger_changes c JOIN ledger_batches b ON b.id = c.batch";

  /** The log from `since` on: what another device, a webhook or an audit reads. */
  function changes(since: number, limit: number): Change[] {
    return sql.all(`${CHANGES} WHERE c.seq > ? ORDER BY c.seq LIMIT ?`, since, limit).map(toChange);
  }

  function history(limit: number): Batch[] {
    return sql
      .all(
        `SELECT b.*, (SELECT COUNT(*) FROM ledger_changes c WHERE c.batch = b.id) AS changes,
           EXISTS (SELECT 1 FROM ledger_batches u WHERE u.undoes = b.id) AS undone
         FROM ledger_batches b ORDER BY b.seq DESC LIMIT ?`,
        limit,
      )
      .map((row) => ({
        batch: String(row.id),
        at: new Date(int(row.at)).toISOString(),
        actor: { id: String(row.actor_id), name: String(row.actor_name) },
        summary: String(row.summary),
        changes: int(row.changes),
        undoes: text(row.undoes),
        undone: row.undone === 1,
      }));
  }

  function entryRow(id: string): SqlRow {
    const row = sql.all(
      `SELECT ${ENTRY_COLUMNS}, l.raw, i.name AS import_name FROM ${ENTRIES}
       LEFT JOIN ledger_imports i ON i.id = l.import_id WHERE l.id = ? AND l.voided = 0`,
      id,
    )[0];
    if (!row) throw notFound("The entry");
    return row;
  }

  function entry(id: string): EntryDetail {
    const row = entryRow(id);
    return {
      ...toEntries([row])[0]!,
      raw: row.raw === null ? null : (JSON.parse(String(row.raw)) as Record<string, string>),
      importName: text(row.import_name),
      history: sql.all(`${CHANGES} WHERE c.target = ? ORDER BY c.seq DESC`, id).map(toChange),
    };
  }

  function usable(accountId: string): AccountState {
    const found = accountState(accountId);
    if (!found) throw notFound("The account");
    if (found.archived) throw invalid(`${found.name} is archived.`);
    return found;
  }

  function createEntry(actor: Actor, input: NewEntry): Changed<Entry> {
    const sent = sql.all("SELECT id FROM ledger_lines WHERE key = ?", input.key)[0];
    if (sent) return { data: toEntries([entryRow(String(sent.id))])[0]!, batch: null };
    const { currency } = usable(input.accountId);
    if (input.categoryId) category(input.categoryId);
    return change(
      actor,
      () => "Added an entry",
      (record) => {
        const id = newId();
        insertLine(
          {
            id,
            accountId: input.accountId,
            currency,
            bookedOn: input.bookedOn,
            valueOn: null,
            amountMinor: input.amountMinor,
            description: input.description,
            counterparty: input.counterparty,
            counterpartyAccount: null,
            reference: null,
            externalId: null,
            raw: null,
            source: "manual",
            importId: null,
            key: input.key,
          },
          { categoryId: input.categoryId, note: input.note },
        );
        record("line", id, null, lineState(id));
        runRules(record, " AND l.id = ?", id);
        return toEntries([entryRow(id)])[0]!;
      },
    );
  }

  function manual(id: string): LineState {
    const row = lineRow(id);
    if (!row || row.voided !== 0) throw notFound("The entry");
    if (row.source !== "manual")
      throw invalid("A line from a statement stays as the bank stated it.");
    return lineState(id)!;
  }

  function amendEntry(actor: Actor, id: string, patch: EntryPatch): Changed<Entry> {
    const before = manual(id);
    const after = { ...before, ...patch };
    if (after.accountId !== before.accountId) usable(after.accountId);
    return change(
      actor,
      () => "Edited an entry",
      (record) => {
        if (same(before, after)) return toEntries([entryRow(id)])[0]!;
        const other = toEntries([entryRow(id)])[0]!.pairedWith;
        // No longer the other side of its transfer: each is an entry of its own again.
        if (
          other &&
          (after.amountMinor !== before.amountMinor || after.accountId !== before.accountId)
        )
          setPair(record, id, null, other, null);
        applyLine(id, after);
        record("line", id, before, after);
        const splits = layerState(id)!.splits;
        // Parts that no longer add up to the amount aren't its parts.
        if (after.amountMinor !== before.amountMinor && splits.length) {
          applyLayer(id, { splits: [] });
          record("layer", id, { splits }, { splits: [] });
        }
        return toEntries([entryRow(id)])[0]!;
      },
    );
  }

  function removeEntry(actor: Actor, id: string): Changed<null> {
    const before = manual(id);
    return change(
      actor,
      () => "Deleted an entry",
      (record) => {
        const other = toEntries([entryRow(id)])[0]!.pairedWith;
        // Its transfer's other side is an entry of its own again.
        if (other) setPair(record, id, null, other, null);
        applyLine(id, null);
        record("line", id, before, null);
        return null;
      },
    );
  }

  function ruleState(id: string): RuleState | null {
    const row = sql.all(
      "SELECT match, effect FROM ledger_rules WHERE id = ? AND removed = 0",
      id,
    )[0];
    return row
      ? {
          match: JSON.parse(String(row.match)) as RuleMatch,
          set: JSON.parse(String(row.effect)) as Rule["set"],
        }
      : null;
  }

  function applyRule(id: string, state: RuleState | null): void {
    if (!state) {
      sql.run("UPDATE ledger_rules SET removed = 1 WHERE id = ?", id);
      return;
    }
    sql.run(
      `INSERT INTO ledger_rules (id, match, effect, position)
       VALUES (?, ?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM ledger_rules))
       ON CONFLICT (id) DO UPDATE SET match = excluded.match, effect = excluded.effect, removed = 0`,
      id,
      JSON.stringify(state.match),
      JSON.stringify(state.set),
    );
  }

  function rules(): Rule[] {
    return sql.all("SELECT * FROM ledger_rules WHERE removed = 0 ORDER BY position").map((row) => ({
      id: String(row.id),
      match: JSON.parse(String(row.match)) as RuleMatch,
      set: JSON.parse(String(row.effect)) as Rule["set"],
    }));
  }

  /** The entries a rule is for: the bank's own words hold its text, whatever their case. */
  function matchSql(match: RuleMatch): { where: string; params: SqlValue[] } {
    const like = `%${match.text.replace(/[\\%_]/g, "\\$&")}%`;
    const where = [
      "l.voided = 0",
      "(l.description LIKE ? ESCAPE '\\' OR l.counterparty LIKE ? ESCAPE '\\')",
    ];
    const params: SqlValue[] = [like, like];
    if (match.account) {
      where.push("l.account_id = ?");
      params.push(match.account);
    }
    if (match.direction) where.push(`l.amount_minor ${match.direction === "in" ? ">" : "<"} 0`);
    return { where: where.join(" AND "), params };
  }

  function previewRule(match: RuleMatch): RulePreview {
    const { where, params } = matchSql(match);
    const count = (more = "") =>
      int(sql.all(`SELECT COUNT(*) AS n FROM ${ENTRIES} WHERE ${where}${more}`, ...params)[0]?.n);
    return {
      matches: count(),
      uncategorized: count(` AND ${UNCATEGORIZED}`),
      sample: toEntries(
        sql.all(
          `SELECT ${ENTRY_COLUMNS} FROM ${ENTRIES} WHERE ${where}
           ORDER BY l.booked_on DESC, l.seq DESC LIMIT 12`,
          ...params,
        ),
      ),
    };
  }

  /**
   * Has a rule decide the entries it matches that nobody has decided: a category where there is
   * none, its merchant where none is set. `scope` narrows it to an import's lines or one entry.
   */
  function runRule(record: Recorder, rule: Rule, scope = "", ...scoped: SqlValue[]): number {
    const { where, params } = matchSql(rule.match);
    const ids = sql
      .all(
        `SELECT l.id FROM ${ENTRIES} WHERE ${where} AND ${UNCATEGORIZED}${scope}`,
        ...params,
        ...scoped,
      )
      .map((row) => String(row.id));
    for (const id of ids) {
      const current = layerState(id)!;
      const patch: Partial<LayerState> = {
        ruleId: rule.id,
        ...(rule.set.categoryId ? { categoryId: rule.set.categoryId } : {}),
        ...(rule.set.merchant && !current.merchant ? { merchant: rule.set.merchant } : {}),
      };
      const before = read("layer", id, Object.keys(patch));
      applyLayer(id, patch);
      record("layer", id, before, patch);
    }
    return ids.length;
  }

  /** Every rule, oldest first, over new lines: the first to match an entry decides it. */
  function runRules(record: Recorder, scope: string, ...scoped: SqlValue[]): void {
    for (const rule of rules()) runRule(record, rule, scope, ...scoped);
  }

  function createRule(actor: Actor, input: NewRule): Changed<{ rule: Rule; applied: number }> {
    if (input.set.categoryId) category(input.set.categoryId);
    if (input.match.account) account(input.match.account);
    const asked = { ...input.match, text: input.match.text.toLowerCase() };
    if (rules().some((r) => same({ ...r.match, text: r.match.text.toLowerCase() }, asked)))
      throw conflict("There is already a rule for that.");
    return change(
      actor,
      ({ applied }) =>
        `Added a rule for “${input.match.text}”${applied ? ` and applied it to ${applied === 1 ? "an entry" : `${applied} entries`}` : ""}`,
      (record) => {
        const rule: Rule = { id: newId(), match: input.match, set: input.set };
        applyRule(rule.id, { match: rule.match, set: rule.set });
        record("rule", rule.id, null, { match: rule.match, set: rule.set });
        return { rule, applied: input.applyToPast ? runRule(record, rule) : 0 };
      },
    );
  }

  /** The rule stops deciding new entries; what it decided stays. */
  function removeRule(actor: Actor, id: string): Changed<null> {
    const before = ruleState(id);
    if (!before) throw notFound("The rule");
    return change(
      actor,
      () => `Removed the rule for “${before.match.text}”`,
      (record) => {
        applyRule(id, null);
        record("rule", id, before, null);
        return null;
      },
    );
  }

  function setPair(
    record: Recorder,
    a: string,
    aWith: string | null,
    b: string,
    bWith: string | null,
  ): void {
    for (const [id, pairedWith] of [
      [a, aWith],
      [b, bWith],
    ] as const) {
      const before = read("layer", id, ["pairedWith"]);
      applyLayer(id, { pairedWith });
      record("layer", id, before, { pairedWith });
    }
  }

  function annotate(actor: Actor, { ids, set }: Annotation): Changed<{ changed: number }> {
    const patch: Partial<LayerState> = { ...set };
    if (patch.categoryId) category(patch.categoryId);
    for (const split of patch.splits ?? []) if (split.categoryId) category(split.categoryId);
    if (patch.tags) patch.tags = [...new Set(patch.tags)];
    const tab = patch.tabId ? (read("tab", patch.tabId) as TabState | null) : null;
    if (patch.tabId && !tab) throw notFound("That tab");
    for (const proof of patch.proofIds ?? [])
      if (!read("proof", proof)) throw notFound("The proof");
    // With proof, it is neither owed one nor in no need of one.
    if (patch.proofIds?.length) patch.proofMark = null;
    // Decided by hand, it is no longer the rule's.
    if (patch.categoryId !== undefined || patch.splits) patch.ruleId = null;
    if (patch.splits?.length) {
      if (ids.length !== 1) throw invalid("Split one entry at a time.");
      const row = entryRow(ids[0]!);
      if (patch.splits.reduce((sum, s) => sum + s.amountMinor, 0) !== int(row.amount_minor))
        throw invalid("The parts don't add up to the entry's amount.");
      patch.categoryId = null;
    } else if (patch.categoryId !== undefined) patch.splits = [];
    const keys = Object.keys(patch);
    const only = keys.every((k) => k === "categoryId" || k === "splits" || k === "ruleId");
    const owed = keys.length === 1 && tab ? tab.name : null;
    return change(
      actor,
      ({ changed }) =>
        `${owed ? "Put" : patch.splits?.length ? "Split" : only ? "Categorized" : "Edited"} ${changed === 1 ? "an entry" : `${changed} entries`}${owed ? ` on ${owed}` : ""}`,
      (record) => {
        let changed = 0;
        for (const id of ids) {
          entryRow(id);
          const before = read("layer", id, keys);
          if (same(before, patch)) continue;
          applyLayer(id, patch);
          record("layer", id, before, patch);
          changed++;
        }
        return { changed };
      },
    );
  }

  /** Which of a statement's lines the ledger holds already. `named`: those it held without the bank's id for them. */
  function compare(accountId: string, lines: readonly Line[]) {
    usable(accountId);
    const days = lines.map((l) => l.bookedOn).sort();
    const held = sql.all(
      "SELECT fingerprint, external_id FROM ledger_lines WHERE account_id = ? AND voided = 0 AND booked_on >= ? AND booked_on <= ?",
      accountId,
      days[0]!,
      days.at(-1)!,
    );
    const ids = new Set(
      lines.some((l) => l.externalId)
        ? sql
            .all(
              "SELECT external_id FROM ledger_lines WHERE account_id = ? AND voided = 0 AND external_id IS NOT NULL",
              accountId,
            )
            .map((row) => String(row.external_id))
        : [],
    );
    // A statement may hold the same line twice (two coffees, one morning): the ledger holding one
    // makes only the first a duplicate.
    const all = new Map<string, number>();
    const unnamed = new Map<string, number>();
    for (const row of held) {
      const print = String(row.fingerprint);
      all.set(print, (all.get(print) ?? 0) + 1);
      if (row.external_id === null) unnamed.set(print, (unnamed.get(print) ?? 0) + 1);
    }
    const met = new Map<string, number>();
    const named: { externalId: string; fingerprint: string }[] = [];
    const statuses = lines.map((line) => {
      if (line.externalId) {
        if (ids.has(line.externalId)) return "duplicate";
        ids.add(line.externalId);
      }
      const print = fingerprint(line);
      const nth = met.get(print) ?? 0;
      met.set(print, nth + 1);
      // One the bank names can only be a line the ledger holds unnamed, from another format.
      if (nth >= ((line.externalId ? unnamed : all).get(print) ?? 0)) return "new";
      if (line.externalId) named.push({ externalId: line.externalId, fingerprint: print });
      return "duplicate";
    });
    const fresh = statuses.filter((s) => s === "new").length;
    return { lines: statuses, new: fresh, duplicates: statuses.length - fresh, named };
  }

  function previewImport(accountId: string, lines: readonly Line[]): ImportPreview {
    const { lines: statuses, new: fresh, duplicates } = compare(accountId, lines);
    return { lines: statuses, new: fresh, duplicates };
  }

  function toImport(row: SqlRow): Import {
    return {
      id: String(row.id),
      accountId: String(row.account_id),
      name: String(row.name),
      format: row.format as Import["format"],
      added: int(row.added),
      duplicates: int(row.duplicates),
      createdAt: new Date(int(row.at)).toISOString(),
      actor: { id: String(row.actor_id), name: String(row.actor_name) },
      undone: row.voided === 1,
    };
  }

  const IMPORTS =
    "SELECT i.*, b.at, b.actor_id, b.actor_name FROM ledger_imports i JOIN ledger_batches b ON b.id = i.batch";

  function imports(): Import[] {
    return sql.all(`${IMPORTS} ORDER BY b.seq DESC LIMIT 200`).map(toImport);
  }

  /** Adds the statement's lines the ledger doesn't hold yet. */
  function importLines(actor: Actor, input: ImportInput): Changed<Import> {
    const sent = sql.all(`${IMPORTS} WHERE i.key = ?`, input.key)[0];
    if (sent) return { data: toImport(sent), batch: String(sent.batch) };
    const { currency } = usable(input.accountId);
    const preview = compare(input.accountId, input.lines);
    // The line the ledger held unnamed is the bank's: knowing its id, it is found by it from now on,
    // whatever the bank later says of it.
    for (const { externalId, fingerprint: print } of preview.named)
      sql.run(
        `UPDATE ledger_lines SET external_id = ? WHERE seq = (
           SELECT seq FROM ledger_lines WHERE account_id = ? AND voided = 0 AND external_id IS NULL
             AND fingerprint = ? ORDER BY seq LIMIT 1)`,
        externalId,
        input.accountId,
        print,
      );
    const id = newId();
    const nothing: Import = {
      id,
      accountId: input.accountId,
      name: input.name,
      format: input.format,
      added: 0,
      duplicates: preview.duplicates,
      createdAt: new Date(now()).toISOString(),
      actor,
      undone: false,
    };
    if (!preview.new) return { data: nothing, batch: null };
    const done = change(
      actor,
      () =>
        `Imported ${preview.new === 1 ? "an entry" : `${preview.new} entries`} from ${input.name}`,
      (record, batch) => {
        input.lines.forEach((line, i) => {
          if (preview.lines[i] !== "new") return;
          insertLine(
            {
              ...line,
              id: newId(),
              accountId: input.accountId,
              currency,
              source: "import",
              importId: id,
              key: null,
            },
            { categoryId: null, note: "" },
          );
        });
        sql.run(
          "INSERT INTO ledger_imports (id, account_id, name, format, key, added, duplicates, batch) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
          id,
          input.accountId,
          input.name,
          input.format,
          input.key,
          preview.new,
          preview.duplicates,
          batch,
        );
        record("import", id, null, importState(id));
        runRules(record, " AND l.import_id = ?", id);
      },
    );
    return { data: toImport(sql.all(`${IMPORTS} WHERE i.id = ?`, id)[0]!), batch: done.batch };
  }

  /**
   * Takes a batch back, by writing its reverse. What has changed again since is left as it is
   * now: undoing a bulk edit doesn't overwrite a later correction.
   */
  /**
   * Whether an entry's amount or account can't go back: its parts, or its transfer's other side,
   * were decided since on what it has now.
   */
  function holdsAmount(id: string, before: LineState | null, after: LineState | null): boolean {
    if (!before || !after) return false;
    if (before.amountMinor === after.amountMinor && before.accountId === after.accountId)
      return false;
    const entry = toEntries([entryRow(id)])[0]!;
    return entry.splits.length > 0 || entry.pairedWith !== null;
  }

  /** Whether two entries are each other's side of a transfer still, for an undo that would pair them again. */
  function stillPair(id: string, otherId: string): boolean {
    const found = entriesById([id, otherId]);
    const one = found.get(id);
    const other = found.get(otherId);
    if (!one || !other || one.accountId === other.accountId) return false;
    if (other.pairedWith && other.pairedWith !== id) return false;
    return one.currency === other.currency
      ? one.amountMinor + other.amountMinor === 0
      : one.amountMinor * other.amountMinor < 0;
  }

  function undo(actor: Actor, batch: string): Changed<{ reverted: number; skipped: number }> {
    const target = sql.all("SELECT summary FROM ledger_batches WHERE id = ?", batch)[0];
    if (!target) throw notFound("That change");
    if (sql.all("SELECT 1 FROM ledger_batches WHERE undoes = ? LIMIT 1", batch)[0])
      throw conflict("That was already undone.");
    const steps = sql.all("SELECT * FROM ledger_changes WHERE batch = ? ORDER BY seq DESC", batch);
    const summary = String(target.summary);
    return change(
      actor,
      () =>
        summary.startsWith("Undid: ")
          ? `Redid: ${summary.slice(7)}`
          : `Undid: ${summary.replace(/^Redid: /, "")}`,
      (record) => {
        let reverted = 0;
        for (const step of steps) {
          const kind = step.kind as Kind;
          const id = String(step.target);
          const before: unknown = step.before === null ? null : JSON.parse(String(step.before));
          const after: unknown = step.after === null ? null : JSON.parse(String(step.after));
          const keys = kind === "layer" ? Object.keys(after as object) : undefined;
          if (!same(read(kind, id, keys), after)) continue;
          if (
            kind === "line" &&
            holdsAmount(id, before as LineState | null, after as LineState | null)
          )
            continue;
          const pairedAgain =
            kind === "layer" ? (before as { pairedWith?: string | null } | null)?.pairedWith : null;
          if (pairedAgain && !stillPair(id, pairedAgain)) continue;
          apply(kind, id, before);
          record(kind, id, after, before);
          reverted++;
        }
        if (!reverted) throw conflict("Nothing left to undo: it has all changed since.");
        return { reverted, skipped: steps.length - reverted };
      },
      batch,
    );
  }

  kinds.rule = { state: ruleState, apply: (id, state) => applyRule(id, state as RuleState | null) };

  return {
    ...store,
    toAccount,
    accounts,
    account,
    createAccount,
    updateAccount,
    categories,
    category,
    parentOf,
    createCategory,
    updateCategory,
    seed,
    toEntries,
    entriesById,
    filterSql,
    totals,
    entries,
    toChange,
    CHANGES,
    changes,
    history,
    entryRow,
    entry,
    usable,
    createEntry,
    manual,
    amendEntry,
    removeEntry,
    ruleState,
    applyRule,
    rules,
    matchSql,
    previewRule,
    runRule,
    runRules,
    createRule,
    removeRule,
    setPair,
    annotate,
    previewImport,
    toImport,
    IMPORTS,
    imports,
    importLines,
    undo,
  };
}

export type Core = ReturnType<typeof openCore>;
