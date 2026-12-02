import type { MessageSummary } from "@otter/client/mail/types";
import { useNavigationContainerRef, type Href } from "expo-router";
import { useEffect, useSyncExternalStore } from "react";

/** What the home shows: a mailbox or custom mailbox by its id, and a folder in it. */
export type Place = { account: string | null; label: string };

let place: Place = { account: null, label: "INBOX" };
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function usePlace(): Place {
  return useSyncExternalStore(subscribe, () => place);
}

/** Shows another mailbox or folder: the same home, what it lists set again (the Swift app's `select`). */
export function setPlace(account: string, label = "INBOX"): void {
  if (place.account === account && place.label === label) return;
  place = { account, label };
  for (const listener of listeners) listener();
}

type Container = ReturnType<typeof useNavigationContainerRef>;

let container: Container | null = null;
const modals = new Set(["search", "compose", "settings"]);

/** The root layout hands over the navigation, for `closeModals` to look through. */
export function useFollowNavigation(): void {
  const ref = useNavigationContainerRef();
  useEffect(() => {
    container = ref;
  }, [ref]);
}

/**
 * Closes Search, Compose and Settings, so what opens next (a notification's conversation) isn't
 * left behind them. They present over the root stack, which may have stacks of their own in front,
 * so they're popped from the root stack itself.
 */
export function closeModals(): void {
  if (!container?.isReady()) return;
  let state = container.getRootState();
  while (!state.routeNames.includes("index")) {
    const route = state.routes[state.index];
    if (!route?.state) return;
    state = route.state as typeof state;
  }
  let count = 0;
  for (let i = state.routes.length - 1; i > 0 && modals.has(state.routes[i]!.name); i -= 1)
    count += 1;
  if (count > 0) container.dispatch({ type: "POP", payload: { count }, target: state.key });
}

/** A draft on its own (or any in Drafts) opens to go on writing; anything else, its conversation. */
export const opensInCompose = (label: string, message: MessageSummary) =>
  message.labelIds.includes("DRAFT") && (label === "DRAFT" || (message.threadCount ?? 1) <= 1);

/** Where a conversation is read: over the mail, or in Search's own stack. */
export type ThreadRoute = "/thread" | "/search/thread";

export function mailHref(
  account: string,
  label: string,
  message: MessageSummary,
  route: ThreadRoute = "/thread",
): Href {
  return opensInCompose(label, message)
    ? { pathname: "/compose", params: { account, draft: message.id, thread: message.threadId } }
    : { pathname: route, params: { account, label, thread: message.threadId } };
}
