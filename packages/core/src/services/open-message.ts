import { logger } from "../logger.ts";
import { raceAbort, requestTimeout } from "../pool.ts";
import { providerFor } from "../providers/index.ts";
import type { MailProvider, Opened } from "../providers/provider.ts";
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
const prefetching = new Map<string, Promise<MessageDetail | null>>();
const superseded = new Map<string, number>();

const cleanupSuperseded = (key: string) => {
  if (!opening.has(key) && !prefetching.has(key)) superseded.delete(key);
};

/**
 * A message the user opened: from the cache, else from its mailbox ahead of
 * the other work there. Asked for again on its way, it answers with the same
 * request. With `prefetch: true` (hover prefetch), runs in the `"prefetch"`
 * lane without `"opened"` priority so explicit opens jump ahead (and skips
 * speculative body prefetch on IMAP's single command connection). null: the
 * mailbox no longer has it.
 */
export function openMessage(
  accountId: string,
  messageId: string,
  options?: { prefetch?: boolean },
): Promise<MessageDetail | null> {
  const provider = providerFor(accountId);
  const resolvedId = provider.currentMessageId?.(accountId, messageId) ?? messageId;
  const cached = mailStore.getMessageDetail(accountId, resolvedId);
  if (cached) return Promise.resolve(cached);
  const key = `${accountId}\n${resolvedId}`;
  if (options?.prefetch) {
    if (provider.kind === "imap") return Promise.resolve(null);
    const activeOpen = opening.get(key);
    if (activeOpen) return activeOpen;
    let pending = prefetching.get(key);
    if (!pending) {
      const gen = superseded.get(key) ?? 0;
      pending = downloadPrefetch(provider, accountId, resolvedId, key, gen).finally(() => {
        prefetching.delete(key);
        cleanupSuperseded(key);
      });
      prefetching.set(key, pending);
    }
    return pending;
  }
  superseded.set(key, (superseded.get(key) ?? 0) + 1);
  let pending = opening.get(key);
  if (!pending) {
    pending = download(provider, accountId, resolvedId).finally(() => {
      opening.delete(key);
      cleanupSuperseded(key);
    });
    opening.set(key, pending);
  }
  return pending;
}

async function downloadPrefetch(
  provider: MailProvider,
  accountId: string,
  messageId: string,
  key: string,
  gen: number,
): Promise<MessageDetail | null> {
  try {
    const detail = await provider.background("prefetch", () =>
      provider.getMessage(accountId, messageId, undefined, "prefetch"),
    );
    // An explicit open superseded this prefetch (and may have confirmed deletion): never overwrite or resurrect.
    if ((superseded.get(key) ?? 0) !== gen) return null;
    mailStore.upsertMessageDetail(accountId, detail);
    return detail;
  } catch (err) {
    if ((superseded.get(key) ?? 0) !== gen) return null;
    if (provider.errorKind(err) === "notFound") {
      forgetMessage(accountId, provider.currentMessageId?.(accountId, messageId) ?? messageId);
      return null;
    }
    throw err;
  }
}

async function download(
  provider: MailProvider,
  accountId: string,
  messageId: string,
): Promise<MessageDetail | null> {
  const startedAt = Date.now();
  const steps: { [step in Parameters<Opened["mark"]>[0]]?: number } = {};
  const deadline = requestTimeout(OPEN_TIMEOUT_MS);
  const opened: Opened = {
    signal: deadline.signal,
    mark: (step) => void (steps[step] ??= Date.now() - startedAt),
  };
  let outcome = "ok";
  try {
    const detail = await raceAbort(
      provider.getMessage(accountId, messageId, opened),
      deadline.signal,
    );
    mailStore.upsertMessageDetail(accountId, detail);
    return detail;
  } catch (err) {
    // Deleted or moved elsewhere since the list was cached: gone, not a failure.
    if (provider.errorKind(err) === "notFound") {
      outcome = "gone";
      forgetMessage(accountId, provider.currentMessageId?.(accountId, messageId) ?? messageId);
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
