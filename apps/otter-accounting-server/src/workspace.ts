import { DurableObject } from "cloudflare:workers";
import {
  endFeeds,
  handleFeedRequest,
  handleLedgerRequest,
  openLedger,
  syncFeeds,
  type BankHost,
  type BankProvider,
  type LedgerRequest,
  type SqlRow,
  type StoredBankApplication,
} from "@otter/ledger";

import { enableBanking } from "./enable-banking.ts";
import { open, seal } from "./seal.ts";
import type { Env } from "./worker.ts";

/**
 * Who asks and as what, checked by the Worker and sent with each request. `state`: what a bank
 * will send back with the user, when the request starts a connection.
 */
export type LedgerContext = Pick<LedgerRequest, "actor" | "role" | "workspace" | "path"> & {
  state?: string;
  /** The application of the account that owns the workspace, for what reaches a bank. */
  application?: StoredBankApplication | null;
};
export const CONTEXT_HEADER = "x-otter-ledger";

/**
 * One workspace's ledger, alone in this object's SQLite: nothing here can read another
 * workspace's lines, and export, restore and delete are of this object.
 */
/** Where the bank sends the user back, on this server. */
export const CALLBACK_PATH = "/api/feeds/callback";

/**
 * Bank connections as an Otter account's own Enable Banking application: they bring it, its key
 * is sealed for that account alone, and no application of Otterware's stands in.
 */
export function bankHost(env: Env): BankHost {
  let made: { sealedKey: string; provider: BankProvider } | null = null;
  const redirectUrl = `${env.PUBLIC_URL}${CALLBACK_PATH}`;
  return {
    redirectUrl,
    seal: (owner, privateKey) => seal(env.SECRETS_KEY, owner, privateKey),
    // Kept while the key is the same: the provider signs a token it then reuses.
    async provider({ appId, sealedKey, owner }) {
      if (made?.sealedKey !== sealedKey)
        made = {
          sealedKey,
          provider: enableBanking({
            appId,
            privateKey: await open(env.SECRETS_KEY, owner, sealedKey),
            redirectUrl,
          }),
        };
      return made.provider;
    },
  };
}

export class WorkspaceLedger extends DurableObject<Env> {
  private ledger;
  private bank;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const { storage } = ctx;
    this.ledger = openLedger({
      all: (query, ...params) => storage.sql.exec(query, ...params).toArray() as SqlRow[],
      run: (query, ...params) => void storage.sql.exec(query, ...params),
      atomic: (work) => storage.transactionSync(work),
    });
    this.bank = bankHost(env);
  }

  override async fetch(request: Request): Promise<Response> {
    const context = JSON.parse(
      decodeURIComponent(request.headers.get(CONTEXT_HEADER) ?? ""),
    ) as LedgerContext;
    const asked: LedgerRequest = {
      ...context,
      method: request.method,
      query: new URL(request.url).searchParams,
      body: request.body ? await request.json().catch(() => undefined) : undefined,
    };
    const answer =
      (await handleFeedRequest(this.ledger, this.bank, {
        ...asked,
        state: context.state ?? "",
        now: Date.now(),
        application: context.application ?? null,
      })) ?? handleLedgerRequest(this.ledger, asked);
    if ("file" in answer)
      return new Response(answer.file.text, {
        headers: {
          "content-type": answer.file.type,
          "content-disposition": `attachment; filename="${answer.file.name}"`,
          "cache-control": "no-store",
        },
      });
    return Response.json(answer.body, {
      status: answer.status,
      headers: { "cache-control": "no-store" },
    });
  }

  /** The schedule's sync of every connection here, through the owner's application. */
  async syncFeeds(application: StoredBankApplication | null): Promise<void> {
    await syncFeeds(
      this.ledger,
      this.bank,
      application,
      { id: "bank-sync", name: "Bank sync" },
      Date.now(),
    );
  }

  /** The owner's application is going: its connections here end with it. */
  async endFeeds(application: StoredBankApplication): Promise<void> {
    await endFeeds(this.ledger, this.bank, application);
  }

  /** The workspace was deleted: its ledger goes, all of it. */
  async destroy(): Promise<void> {
    await this.ctx.storage.deleteAll();
  }
}
