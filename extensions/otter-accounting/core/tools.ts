import { optInt, optStr, type AgentTool } from "@otter/core/extension-kit";

import * as accounting from "./accounting.ts";

async function workspaceNamed(name: string | undefined) {
  const all = await accounting.workspaces();
  const found = name
    ? all.find((w) => w.id === name || w.name.toLowerCase() === name.toLowerCase())
    : all.length === 1
      ? all[0]
      : undefined;
  if (found) return found;
  const known = all.map((w) => w.name).join(", ") || "none";
  throw new Error(
    name ? `No workspace "${name}". Workspaces: ${known}.` : `"workspace" is required: ${known}.`,
  );
}

/** What the agents may read of the ledger. Amounts are in minor units (cents). */
export const accountingTools: AgentTool[] = [
  {
    name: "list_ledger_accounts",
    title: "List ledger accounts",
    description:
      "The user's Otter Accounting workspaces (Personal, Holding…), each with its bank, savings, card and cash accounts, their balances and how many entries have no category yet. Workspaces never mix: a holding's money isn't the user's own to spend. Amounts are integers in the currency's minor unit (1250 in EUR is €12.50).",
    input: { type: "object", properties: {} },
    readOnly: true,
    async run() {
      return Promise.all(
        (await accounting.workspaces()).map(async (workspace) => {
          const { accounts, balances, uncategorized } = await accounting.overview(workspace.id);
          return {
            workspace: workspace.name,
            kind: workspace.kind,
            balances,
            uncategorized,
            accounts: accounts
              .filter((a) => !a.archived)
              .map(({ name, kind, currency, institution, balanceMinor, lastBookedOn }) => ({
                name,
                kind,
                currency,
                institution,
                balanceMinor,
                lastBookedOn,
              })),
            categories: (await accounting.categories(workspace.id))
              .filter((c) => !c.archived)
              .map((c) => c.name),
          };
        }),
      );
    },
  },
  {
    name: "search_ledger_entries",
    title: "Search ledger entries",
    description:
      "Entries of one Otter Accounting workspace, newest first: bank lines and manual cash entries, with the bank's description, the merchant, category, note and tags. Amounts are integers in minor units, negative for money out. `totals` covers everything that matches, not only the entries returned.",
    input: {
      type: "object",
      properties: {
        workspace: {
          type: "string",
          description: "The workspace's name. Required when the user has several.",
        },
        account: { type: "string", description: "An account's name, to search only it." },
        query: {
          type: "string",
          description: "Words in the description, merchant, counterparty, reference, note or tags.",
        },
        from: { type: "string", description: "First day, YYYY-MM-DD." },
        to: { type: "string", description: "Last day, YYYY-MM-DD." },
        category: {
          type: "string",
          description: 'A category\'s name (its subcategories too), or "none" for uncategorized.',
        },
        direction: { type: "string", enum: ["in", "out"] },
        limit: { type: "number", description: "At most this many entries (default 50, max 200)." },
      },
    },
    readOnly: true,
    async run(args) {
      const workspace = await workspaceNamed(optStr(args, "workspace"));
      const [{ accounts }, categories] = await Promise.all([
        accounting.overview(workspace.id),
        accounting.categories(workspace.id),
      ]);
      const named = <T extends { id: string; name: string }>(list: T[], key: string) => {
        const name = optStr(args, key);
        if (!name) return undefined;
        const found = list.find((x) => x.name.toLowerCase() === name.toLowerCase());
        if (!found)
          throw new Error(`No ${key} "${name}". Known: ${list.map((x) => x.name).join(", ")}.`);
        return found.id;
      };
      const direction = optStr(args, "direction");
      const list = await accounting.entries(workspace.id, {
        account: named(accounts, "account"),
        category:
          optStr(args, "category")?.toLowerCase() === "none"
            ? "none"
            : named(categories, "category"),
        q: optStr(args, "query"),
        from: optStr(args, "from"),
        to: optStr(args, "to"),
        direction: direction === "in" || direction === "out" ? direction : undefined,
        limit: optInt(args, "limit", 200) ?? 50,
      });
      const accountName = new Map(accounts.map((a) => [a.id, a.name]));
      const categoryName = new Map(categories.map((c) => [c.id, c.name]));
      return {
        workspace: workspace.name,
        totals: list.totals,
        more: list.pagination.nextCursor !== null,
        entries: list.data.map((e) => ({
          date: e.bookedOn,
          account: accountName.get(e.accountId),
          amountMinor: e.amountMinor,
          currency: e.currency,
          description: e.description,
          merchant: e.merchant,
          counterparty: e.counterparty,
          category: e.splits.length
            ? e.splits.map((s) => ({
                category: s.categoryId ? categoryName.get(s.categoryId) : null,
                amountMinor: s.amountMinor,
              }))
            : e.categoryId
              ? categoryName.get(e.categoryId)
              : null,
          note: e.note || undefined,
          tags: e.tags.length ? e.tags : undefined,
        })),
      };
    },
  },
];
