import { logger } from "../logger.ts";
import { requestTimeout, whenAborted } from "../pool.ts";
import { providerFor } from "../providers/index.ts";
import type { Opened } from "../providers/provider.ts";
import type { MessageDetail } from "../types.ts";
import * as mailStore from "./mail-store.ts";
import { forgetMessage } from "./mail-sync.ts";

/**
 * Waiting its turn and signing in included: past this, a stalled connection
 * ends in an error the reader offers to retry, not a spinner.
 */
const OPEN_TIMEOUT_MS = 30_000;
const SLOW_MS = 5_000;

const opening = new Map<string, Promise<MessageDetail | null>>();

/**
 * A message the user opened: from the cache, else from its mailbox ahead of
 * the other work there. Asked for again on its way, it answers with the same
 * request. null: the mailbox no longer has it.
 */
export function openMessage(accountId: string, messageId: string): Promise<MessageDetail | null> {
  const cached = mailStore.getMessageDetail(accountId, messageId);
  if (cached) return Promise.resolve(cached);
  const key = `${accountId}\n${messageId}`;
  let pending = opening.get(key);
  if (!pending) {
    pending = download(accountId, messageId).finally(() => opening.delete(key));
    opening.set(key, pending);
  }
  return pending;
}

async function download(accountId: string, messageId: string): Promise<MessageDetail | null> {
  const provider = providerFor(accountId);
  const startedAt = Date.now();
  const steps: { [step in Parameters<Opened["mark"]>[0]]?: number } = {};
  const deadline = requestTimeout(OPEN_TIMEOUT_MS);
  const opened: Opened = {
    signal: deadline.signal,
    mark: (step) => void (steps[step] ??= Date.now() - startedAt),
  };
  let outcome = "ok";
  try {
    const detail = await Promise.race([
      provider.getMessage(accountId, messageId, opened),
      whenAborted(deadline.signal),
    ]);
    mailStore.upsertMessageDetail(accountId, detail);
    return detail;
  } catch (err) {
    // Deleted or moved elsewhere since the list was cached: gone, not a failure.
    if (provider.errorKind(err) === "notFound") {
      outcome = "gone";
      forgetMessage(accountId, messageId);
      return null;
    }
    outcome = deadline.signal.aborted ? "timedOut" : (provider.errorKind(err) ?? "failed");
    throw err;
  } finally {
    deadline.abort();
    const ms = Date.now() - startedAt;
    if ((outcome !== "ok" && outcome !== "gone") || ms > SLOW_MS) {
      logger.info("mail", `opening a message: ${outcome}`, { provider: provider.kind, ms, steps });
    }
  }
}
