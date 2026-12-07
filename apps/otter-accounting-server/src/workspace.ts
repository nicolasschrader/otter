import { DurableObject } from "cloudflare:workers";
import {
  handleFeedRequest,
  handleLedgerRequest,
  openLedger,
  syncFeeds,
  type BankProvider,
  type LedgerRequest,
  type SqlRow,
} from "@otter/ledger";

import { enableBanking } from "./enable-banking.ts";
import type { Env } from "./worker.ts";

/**
 * Who asks and as what, checked by the Worker and sent with each request. `state`: what a bank
 * will send back with the user, when the request starts a connection.
 */
export type LedgerContext = Pick<LedgerRequest, "actor" | "role" | "workspace" | "path"> & {
  state?: string;
};
export const CONTEXT_HEADER = "x-otter-ledger";

/**
 * One workspace's ledger, alone in this object's SQLite: nothing here can read another
 * workspace's lines, and export, restore and delete are of this object.
 */
/** Where the bank sends the user back, on this server. */
export const CALLBACK_PATH = "/api/feeds/callback";

/** Enable Banking when the server has its application's key; else each connection says it isn't set up. */
function bankProvider(env: Env): BankProvider {
  if (env.ENABLE_BANKING_APP_ID && env.ENABLE_BANKING_PRIVATE_KEY)
    return enableBanking({
      appId: env.ENABLE_BANKING_APP_ID,
      privateKey: env.ENABLE_BANKING_PRIVATE_KEY,
      redirectUrl: `${env.PUBLIC_URL}${CALLBACK_PATH}`,
    });
  const absent = () =>
    Promise.reject(new Error("Bank connections aren't set up on this server yet."));
  return {
    banks: absent,
    startConsent: absent,
    finishConsent: absent,
    lines: absent,
    endConsent: absent,
  };
}

export class WorkspaceLedger extends DurableObject<Env> {
  private ledger;
  private provider;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const { storage } = ctx;
    this.ledger = openLedger({
      all: (query, ...params) => storage.sql.exec(query, ...params).toArray() as SqlRow[],
      run: (query, ...params) => void storage.sql.exec(query, ...params),
      atomic: (work) => storage.transactionSync(work),
    });
    this.provider = bankProvider(env);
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
      (await handleFeedRequest(this.ledger, this.provider, {
        ...asked,
        state: context.state ?? "",
        now: Date.now(),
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

  /** The schedule's sync of every connection here. Answers how many there are. */
  async syncFeeds(): Promise<number> {
    await syncFeeds(this.ledger, this.provider, { id: "bank-sync", name: "Bank sync" }, Date.now());
    return this.ledger.feeds().length;
  }

  /** The workspace was deleted: its ledger goes, all of it. */
  async destroy(): Promise<void> {
    await this.ctx.storage.deleteAll();
  }
}
