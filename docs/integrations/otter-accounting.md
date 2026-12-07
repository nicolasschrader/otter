# Otter Accounting feature boundary

Otter Accounting (https://accounting.otterware.app) is the Otter account's: it has no sign-in of
its own. It does not own mailbox sync, mail storage, Otter account preferences, relay data or
Drive's documents. Requests start only when the user opens Accounting, searches it from ⌘K, or
an agent asks its tools. A statement is read on the device; only its lines are sent, into the
workspace the user is in, seen only by that workspace's members.

## Owned modules

- `packages/contracts/src/accounting.ts`: the API's schemas and types (workspaces, accounts,
  categories, entries, changes, imports, exports).
- `packages/ledger` (`@otter/ledger`): the ledger over any SQLite, and a workspace's routes over
  it. Statement lines are facts that are never rewritten; what's decided about them is a layer;
  every change is a batch in an append-only log, which Undo reverses. `store.ts` is the rows
  and that log, `core.ts` the ledger over it, and each part has its file (`proofs.ts`,
  `transfers.ts`, `tabs.ts`, `feed-store.ts`, `recurring.ts`, `export.ts`), put together in
  `ledger.ts`. `forecast.ts` is what
  recurs in the booked lines and where it takes each account: a pure function of them, kept
  nowhere, but for the series the user turned off.
- `apps/otter-accounting-server`: the Worker (its README): a directory in D1, a ledger per
  workspace in its own Durable Object, sessions from Otter Accounts through the relay.
  Bank connections are its `feeds.ts`, over a `BankProvider` made from the workspace owner's own
  application (one per Otter account, kept in the directory; Otterware has none): Enable Banking on the server
  (`apps/otter-accounting-server/src/enable-banking.ts`, the key sealed by `seal.ts`), a made-up
  bank in the extension's fake.
- `apps/otter-server`: `POST /v1/accounting/session` trades the Otter session for Accounting's
  (`ACCOUNTING_ORIGIN`'s `suite-session`), beside Drive's.
- `extensions/otter-accounting` (`@otter/extension-otter-accounting`), a built-in extension, on
  Mac, Linux and web:
  - `package.json`: its manifest (`otter`): category `accounting`, kind `module`, contributing
    the `accounting` workspace. It is a Lab and opt-in: `lab: "modules:accounting"`
    (`LAB_FLAGS` in contracts' `flags.ts`) and `defaultEnabled: false`, so it is on once the
    user turns on the Lab and then the module in Settings → Modules. The flag's `visibility` is
    `nightly`: not stable, while deleting an Otter account doesn't delete its workspaces.
  - `core/`: `index.ts` registers the `otterAccounting:*` handlers and the agents' tools;
    `accounting.ts` is the API's client: the session, asked of the relay and kept in the
    platform's secrets until it lapses; each call; `exportFile` (saved with `userFiles.save`);
    and `addEntry`, which keeps an entry in an outbox when Accounting can't be reached and sends
    it later, once (its `key`). `local.ts` keeps the lists last seen (not searches) and the
    outbox, filed under the Otter account. `tools.ts`: `list_ledger_accounts`,
    `search_ledger_entries` and `get_ledger_forecast`, read-only; `list_receipts_to_match`, `get_receipt` (the file, for
    the agent to read) and `describe_receipt` (what it says, which the user confirms).
  - `shared/`: `api.ts` (only `otterAccounting:*` calls, through `@otter/client`), `hooks.ts`
    (TanStack Query), `filters.ts` (places, periods, the category tree), `money.ts`, and
    `import/`: reading a statement (`table.ts`: delimited text and workbooks; `coda.ts`: Belgian
    CODA; `mapping.ts`: which column is which, guessed then corrected).
  - `ui/`: the workspace (`sidebar.tsx`: the workspace picker, accounts and money owed;
    `workspace.tsx`: the main area and its title bar; `ledger-view.tsx`: the ledger with its
    filters, selection and totals; `forecast.tsx`; `entry.tsx`: an entry beside it; `place.ts`:
    where the workspace is), the dialogs (`dialogs.tsx`: which is open, an entry, transfers,
    history; `workspace-dialogs.tsx`: an account, someone owed, a workspace, categories;
    `proof-dialogs.tsx`, `bank-dialogs.tsx`, `rule-dialogs.tsx`, `import-dialog.tsx`),
    ⌘K's results and commands (`search.ts`), Settings → Accounting (`settings.tsx`) and the
    glyph (`glyph.tsx`, standing in until the Otterware kit has an Accounting symbol).
  - `fake/`: the made-up Accounting for `pnpm dev:fake`: the same ledger in the app's own
    database, seeded with a Personal and a Holding workspace. The shells install it beside
    core's made-up services.

## What the platform gained for it

- An `accounting` extension category beside `drive` (contracts' `extensions.ts`), so Settings'
  search finds its page as it finds Drive's (`settings-search.ts`). Its rail module, its row in
  Settings → Modules and its Settings page come from its manifest and workspace, as any
  extension's do (`apps/otter-web/src/main/modules/registry.ts`): nothing else was wired.
- `ExtensionContext.registerTools`: an extension adds tools every agent gets beside Otter's own
  while the user has the extension on (its module, lab and entitlement: core's
  `isUserExtensionEnabled` in `modules.ts`, as the app's own tools follow their modules;
  `extensions.ts`, `services/agent/tools/contributed.ts`). They reach the agents the app runs
  (Claude, Codex, through its MCP server). A gateway's agent (OpenClaw) is lent only the tools
  its gateway plugin declares, which don't include these yet.

## Removing it

Delete `extensions/otter-accounting`, `packages/ledger`, `apps/otter-accounting-server` and
`packages/contracts/src/accounting.ts` (and its export); its lines in the three extension lists
(`apps/otter-desktop/src/extensions.ts`, `apps/otter-web/src/web/extensions.ts`,
`apps/otter-web/src/main/extensions/registry.ts`), the two `installFakeAccounting` calls
(`apps/otter-web/src/web/platform.ts`, `apps/otter-desktop/src/backend.ts`), the
`otterAccounting:exportFile` download channel (`apps/otter-web/src/web/backend.ts`), the relay's
`/v1/accounting/session` and `ACCOUNTING_ORIGIN` (and core's made-up relay's route), the
`modules:accounting` flag in `LAB_FLAGS`, the `accounting` extension category with its entry in
`settings-search.ts`, and this page with its section in `docs/features.md`.
