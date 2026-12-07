import { DurableObject } from "cloudflare:workers";
import { handleLedgerRequest, openLedger, type LedgerRequest, type SqlRow } from "@otter/ledger";

import type { Env } from "./worker.ts";

/** Who asks and as what, checked by the Worker and sent with each request. */
export type LedgerContext = Pick<LedgerRequest, "actor" | "role" | "workspace" | "path">;
export const CONTEXT_HEADER = "x-otter-ledger";

/**
 * One workspace's ledger, alone in this object's SQLite: nothing here can read another
 * workspace's lines, and export, restore and delete are of this object.
 */
export class WorkspaceLedger extends DurableObject<Env> {
  private ledger;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const { storage } = ctx;
    this.ledger = openLedger({
      all: (query, ...params) => storage.sql.exec(query, ...params).toArray() as SqlRow[],
      run: (query, ...params) => void storage.sql.exec(query, ...params),
      atomic: (work) => storage.transactionSync(work),
    });
  }

  override async fetch(request: Request): Promise<Response> {
    const context = JSON.parse(
      decodeURIComponent(request.headers.get(CONTEXT_HEADER) ?? ""),
    ) as LedgerContext;
    const answer = handleLedgerRequest(this.ledger, {
      ...context,
      method: request.method,
      query: new URL(request.url).searchParams,
      body: request.body ? await request.json().catch(() => undefined) : undefined,
    });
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

  /** The workspace was deleted: its ledger goes, all of it. */
  async destroy(): Promise<void> {
    await this.ctx.storage.deleteAll();
  }
}
