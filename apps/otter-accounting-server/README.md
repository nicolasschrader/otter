# Otter Accounting server

https://accounting.otterware.app, a Cloudflare Worker: Otter Accounting's API. It has no pages
and no sign-in of its own. The Accounting plugin in Otter (`extensions/otter-accounting`) is its
client; the API's schemas are in `packages/contracts/src/accounting.ts`.

**Not deployed yet.** `wrangler.jsonc` has a placeholder D1 id; see [First deploy](#first-deploy).

## How it is laid out

- **A directory in D1** (`src/directory.ts`, `migrations/`): users, sessions, workspaces and who
  is a member of each as what (`owner`, `editor`, `viewer`). It holds no line of any ledger.
- **A ledger per workspace**, each in its own Durable Object's SQLite (`src/workspace.ts`,
  `WorkspaceLedger`, named by the workspace's id). Personal and Holding can't leak into each
  other: no query here can name another workspace's rows, and export, restore and delete are of
  one object. The ledger itself is `@otter/ledger` (`packages/ledger`): its schema, the change
  log, imports, queries and export, and the workspace's routes over it (`handleLedgerRequest`).
  The Worker checks who asks and as what, then hands the request to the object with that in a
  header (`x-otter-ledger`) only it sets.
- **Sessions** (`POST /api/auth/suite-session`): the relay sends the Otter session's token
  (`POST /v1/accounting/session` there); this Worker asks Otter Accounts whose it is
  (`OTTER_AUTH_URL`'s `/get-session`) and answers a session of its own, kept as a hash, which
  ends with the Otter session and within the hour either way: that hour is how long a signed-out
  Otter session can still reach Accounting.

## The ledger's rule

A statement's line is a fact: its day, amount and words are never rewritten. What someone decides
about it (merchant, category, splits, note, tags) is a layer over it, and every change to
anything is written to an append-only log, a batch per request. The log is the history of
corrections, what Undo reverses (by writing the reverse as a new batch, leaving alone what has
changed again since), and what sync and webhooks will read (`GET …/changes?since=`). Amounts are
integers in the currency's minor unit.

Schema changes are migrations in `packages/ledger/src/sql.ts`, run by each object when it next
wakes: a migration only adds, so an object still on the last schema keeps working until then.

## API

All under `/api/v1`, with `Authorization: Bearer <session>`:

| Route                                      | What                                                         |
| ------------------------------------------ | ------------------------------------------------------------ |
| `GET, POST /workspaces`                    | yours (a first Personal one is made), a new one              |
| `PATCH, DELETE /workspaces/:id`            | rename; delete with its ledger (owner)                       |
| `GET …/overview`                           | accounts with balances, balances by currency, uncategorized  |
| `GET, POST …/accounts`, `PATCH …/:id`      | accounts; archive with `archived`                            |
| `GET, POST …/categories`, `PATCH …/:id`    | two levels of categories                                     |
| `GET …/entries`                            | filter, search, sort, page (`cursor`), totals of all matches |
| `POST …/entries`                           | a manual entry; its `key` makes a retry add it once          |
| `PATCH …/entries`                          | set category, merchant, note, tags or splits on many         |
| `GET, PATCH, DELETE …/entries/:id`         | one entry with its history; a manual entry's own facts       |
| `POST …/imports/preview`, `POST …/imports` | which lines the ledger already holds; add the rest (`key`)   |
| `GET …/imports`, `GET …/history`           | imports; batches, newest first                               |
| `GET, POST …/rules`, `DELETE …/:id`        | rules that decide new entries; one may decide the past too   |
| `POST …/rules/preview`                     | what a rule would match, before it exists                    |
| `GET, POST …/transfers`                    | entries that look like one transfer; pair them               |
| `DELETE …/transfers/:id`                   | unpair                                                       |
| `POST …/transfers/counterpart`             | add an entry's other side to an account and pair them        |
| `POST …/undo`                              | reverse a batch                                              |
| `GET …/changes?since=`                     | the change log                                               |
| `GET …/export?format=csv\|json`            | the entries a filter matches; or the whole workspace         |

Errors are `{ error: { code, message } }`. A workspace you aren't a member of reads as not there.

## Run and test

```sh
pnpm --filter @otter/otter-accounting-server test       # the Worker in Miniflare: real D1 and Durable Objects
pnpm --filter @otter/ledger test                        # the ledger on Node's SQLite
pnpm --filter @otter/otter-accounting-server typecheck
```

`pnpm dev:fake` needs none of this: the plugin's made-up server
(`extensions/otter-accounting/fake`) runs the same ledger in the app's own database.

## First deploy

Nothing here is created yet. In order:

1. `wrangler d1 create otter-accounting`, and put its id in `wrangler.jsonc`.
2. `pnpm --filter @otter/otter-accounting-server run deploy` (migrations, then the Worker with its
   `WorkspaceLedger` class and the `accounting.otterware.app` custom domain).
3. Deploy the relay, which gains `ACCOUNTING_ORIGIN` and `/v1/accounting/session`.
4. Add a Workers Builds trigger for this app, as the other Workers have.
5. Let released apps have the module: remove the development-only checks (`available` in
   `extensions/otter-accounting/ui/index.tsx`, and the shells' extension lists).

## Not here yet

Bank feeds, proof files (R2), the receipt address, scoped keys, webhooks and roles beyond the
owner come with their own steps. Deleting an Otter account doesn't yet delete its workspaces:
Otter Accounts must tell this Worker, as it tells Drive, before anyone but its author uses it.
