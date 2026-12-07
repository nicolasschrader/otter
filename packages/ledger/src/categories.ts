import type { CategoryKind, WorkspaceKind } from "@otter/contracts/accounting";

type Seed = { name: string; kind: CategoryKind; children?: string[] };

/** What a new workspace starts with: a place for most lines, to rename or add to. */
export const DEFAULT_CATEGORIES: Record<WorkspaceKind, readonly Seed[]> = {
  personal: [
    { name: "Income", kind: "income", children: ["Salary", "Reimbursements", "Other income"] },
    {
      name: "Housing",
      kind: "expense",
      children: ["Rent", "Utilities", "Internet & phone", "Household"],
    },
    { name: "Food", kind: "expense", children: ["Groceries", "Restaurants & cafés"] },
    { name: "Transport", kind: "expense", children: ["Public transport", "Car", "Taxi"] },
    { name: "Health", kind: "expense" },
    { name: "Shopping", kind: "expense" },
    { name: "Leisure", kind: "expense", children: ["Travel", "Subscriptions", "Going out"] },
    { name: "Financial", kind: "expense", children: ["Bank fees", "Insurance", "Taxes"] },
    { name: "Transfers", kind: "transfer" },
  ],
  holding: [
    { name: "Income", kind: "income", children: ["Dividends", "Interest", "Management fees"] },
    {
      name: "Costs",
      kind: "expense",
      children: ["Accounting & legal", "Bank fees", "Software", "Travel", "Office"],
    },
    { name: "Taxes", kind: "expense", children: ["Corporate tax", "VAT"] },
    { name: "Owner", kind: "transfer", children: ["Contributions", "Loans", "Distributions"] },
    { name: "Transfers", kind: "transfer" },
  ],
};
