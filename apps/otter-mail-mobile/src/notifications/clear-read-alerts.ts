import { listen } from "@otter/client/bridge";
import { mailApi } from "@otter/client/mail/api";
import { pushTrigger } from "@otter/mobile/notifications";
import {
  dismissNotificationAsync,
  getPresentedNotificationsAsync,
  type Notification,
} from "expo-notifications";
import { AppState } from "react-native";

/** The mailbox and message an alert is about: the relay's push or one core showed. */
function alertedMessage(notification: Notification) {
  const data = notification.request.content.data as Record<string, unknown> | undefined;
  const payload = pushTrigger(notification)?.payload as Record<string, unknown> | undefined;
  const otter = (data?.otter ?? payload?.otter) as Record<string, unknown> | undefined;
  if (typeof otter?.email === "string") {
    const enriched =
      typeof data?.message === "string" && data.message
        ? data.message
        : typeof payload?.message === "string" && payload.message
          ? payload.message
          : undefined;
    let messageId = enriched;
    if (!messageId && typeof otter.messageId === "string" && otter.messageId) {
      if (otter.provider === "imap") {
        if (/^\d+:\d+:.+/s.test(otter.messageId)) messageId = otter.messageId;
        else if (
          /^\d+$/.test(otter.messageId) &&
          typeof otter.uidValidity === "number" &&
          Number.isFinite(otter.uidValidity) &&
          typeof otter.folder === "string" &&
          otter.folder
        ) {
          messageId = `${otter.uidValidity}:${otter.messageId}:${otter.folder}`;
        }
      } else {
        messageId = otter.messageId;
      }
    }
    if (messageId) return { email: otter.email.toLowerCase(), messageId };
    return null;
  }
  const open = data?.open as Record<string, unknown> | undefined;
  if (typeof open?.accountId === "string" && typeof open.messageId === "string")
    return { accountId: open.accountId, messageId: open.messageId };
  return null;
}

const MAX_TRACKED_DELETIONS = 500;

export async function clearReadAlerts(confirmedDeleted?: ReadonlyMap<string, ReadonlySet<string>>) {
  const shown = await getPresentedNotificationsAsync();
  if (!shown.length) return;
  const accounts = await mailApi.listAccounts();
  for (const notification of shown) {
    const alerted = alertedMessage(notification);
    if (!alerted) continue;
    const account = accounts.find((entry) =>
      "email" in alerted
        ? entry.email.toLowerCase() === alerted.email
        : entry.id === alerted.accountId,
    );
    if (!account || account.signedOut) continue;
    if (confirmedDeleted?.get(account.id)?.has(alerted.messageId)) {
      await dismissNotificationAsync(notification.request.identifier);
      continue;
    }
    // From the cache only: downloading bodies here would hold up the one the user opens,
    // and an uncached message stays in Notification Center until sync caches its labels.
    const labels = await mailApi.getCachedLabelIds(account.id, alerted.messageId);
    if (!labels) continue;
    const stale =
      !labels.includes("UNREAD") || labels.some((label) => label === "TRASH" || label === "SPAM");
    if (stale) await dismissNotificationAsync(notification.request.identifier);
  }
}

/**
 * Removes the alerts for mail this iPhone knows is read or gone, each time the app comes to the
 * front or its mail changes: the relay's silent push saying so can be late, or never come.
 */
export function followReadAlerts(): () => void {
  const confirmedDeleted = new Map<string, Set<string>>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const soon = () => {
    clearTimeout(timer);
    timer = setTimeout(
      () =>
        void clearReadAlerts(confirmedDeleted).catch((error: unknown) =>
          console.warn("Couldn't clear read mail's alerts", error),
        ),
      1000,
    );
  };
  soon();
  const foreground = AppState.addEventListener("change", (state) => {
    if (state === "active") soon();
  });
  const offMail = listen("gmail:mail-changed", soon);
  const offDeleted = listen("gmail:messages-deleted", (payload) => {
    const data = payload as { accountId?: unknown; messageIds?: unknown } | undefined;
    if (typeof data?.accountId !== "string" || !Array.isArray(data.messageIds)) return;
    let ids = confirmedDeleted.get(data.accountId);
    if (!ids) confirmedDeleted.set(data.accountId, (ids = new Set()));
    let added = false;
    for (const id of data.messageIds) {
      if (typeof id !== "string" || !id) continue;
      ids.delete(id);
      ids.add(id);
      added = true;
    }
    while (ids.size > MAX_TRACKED_DELETIONS) {
      const oldest = ids.values().next().value;
      if (oldest === undefined) break;
      ids.delete(oldest);
    }
    if (added) soon();
  });
  const offAccounts = listen("gmail:accounts-changed", soon);
  return () => {
    clearTimeout(timer);
    foreground.remove();
    offMail();
    offDeleted();
    offAccounts();
  };
}
