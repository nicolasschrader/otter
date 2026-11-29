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
  const data = notification.request.content.data;
  const otter = (data?.otter ?? pushTrigger(notification)?.payload?.otter) as
    | Record<string, unknown>
    | undefined;
  if (typeof otter?.email === "string" && typeof otter.messageId === "string")
    return { email: otter.email.toLowerCase(), messageId: otter.messageId };
  const open = data?.open as Record<string, unknown> | undefined;
  if (typeof open?.accountId === "string" && typeof open.messageId === "string")
    return { accountId: open.accountId, messageId: open.messageId };
  return null;
}

async function clearReadAlerts() {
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
    const message = await mailApi.getMessage(account.id, alerted.messageId).catch(() => undefined);
    if (message === undefined) continue;
    if (
      message === null ||
      !message.unread ||
      message.labelIds.some((label) => label === "TRASH" || label === "SPAM")
    )
      await dismissNotificationAsync(notification.request.identifier);
  }
}

/**
 * Removes the alerts for mail this iPhone knows is read or gone, each time the app comes to the
 * front or its mail changes: the relay's silent push saying so can be late, or never come.
 */
export function followReadAlerts(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const soon = () => {
    clearTimeout(timer);
    timer = setTimeout(
      () =>
        void clearReadAlerts().catch((error: unknown) =>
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
  const offAccounts = listen("gmail:accounts-changed", soon);
  return () => {
    clearTimeout(timer);
    foreground.remove();
    offMail();
    offAccounts();
  };
}
