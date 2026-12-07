import type { Notification } from "expo-notifications";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const listeners = new Map<string, Set<(params: unknown) => void>>();
const listAccounts = vi.fn();
const getCachedLabelIds = vi.fn();
const getMessage = vi.fn();
const getPresentedNotificationsAsync = vi.fn();
const dismissNotificationAsync = vi.fn();

vi.mock("@otter/client/bridge", () => ({
  listen: (channel: string, listener: (params: unknown) => void) => {
    let set = listeners.get(channel);
    if (!set) listeners.set(channel, (set = new Set()));
    set.add(listener);
    return () => set!.delete(listener);
  },
}));

vi.mock("@otter/client/mail/api", () => ({
  mailApi: { listAccounts, getCachedLabelIds, getMessage },
}));

vi.mock("@otter/mobile/notifications", () => ({
  pushTrigger: () => null,
}));

vi.mock("expo-notifications", () => ({
  getPresentedNotificationsAsync,
  dismissNotificationAsync,
}));

vi.mock("react-native", () => ({
  AppState: {
    addEventListener: vi.fn(() => ({ remove: vi.fn() })),
  },
}));

const { clearReadAlerts, followReadAlerts } = await import("./clear-read-alerts.ts");

function pushAlert(identifier: string, email: string, messageId: string): Notification {
  return {
    request: {
      identifier,
      content: {
        data: { otter: { email, messageId } },
      },
      trigger: null,
    },
  } as unknown as Notification;
}

function emit(channel: string, params?: unknown) {
  for (const listener of listeners.get(channel) ?? []) listener(params);
}

beforeEach(() => {
  listeners.clear();
  listAccounts.mockReset();
  getCachedLabelIds.mockReset();
  getMessage.mockReset();
  getPresentedNotificationsAsync.mockReset();
  dismissNotificationAsync.mockReset();
  listAccounts.mockResolvedValue([{ id: "me@gmail.test", email: "me@gmail.test" }]);
  dismissNotificationAsync.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("clearReadAlerts", () => {
  it("dismisses alerts for confirmed deletions while preserving uncached new arrivals without fetching bodies", async () => {
    getPresentedNotificationsAsync.mockResolvedValue([
      pushAlert("notif-deleted", "me@gmail.test", "m-deleted"),
      pushAlert("notif-uncached", "me@gmail.test", "m-uncached"),
      pushAlert("notif-unread", "me@gmail.test", "m-unread"),
    ]);
    getCachedLabelIds.mockImplementation(async (_accountId: string, messageId: string) => {
      if (messageId === "m-unread") return ["INBOX", "UNREAD"];
      return null;
    });

    const confirmedDeleted = new Map<string, Set<string>>([
      ["me@gmail.test", new Set(["m-deleted"])],
    ]);
    await clearReadAlerts(confirmedDeleted);

    expect(dismissNotificationAsync).toHaveBeenCalledTimes(1);
    expect(dismissNotificationAsync).toHaveBeenCalledWith("notif-deleted");
    expect(getMessage).not.toHaveBeenCalled();
  });

  it("subscribes to gmail:messages-deleted in followReadAlerts and dismisses matching alerts", async () => {
    vi.useFakeTimers();
    getPresentedNotificationsAsync.mockResolvedValue([
      pushAlert("notif-deleted", "me@gmail.test", "m-deleted"),
      pushAlert("notif-uncached", "me@gmail.test", "m-uncached"),
    ]);
    getCachedLabelIds.mockResolvedValue(null);

    const stop = followReadAlerts();
    // Initial sweep preserves both uncached alerts.
    await vi.advanceTimersByTimeAsync(1000);
    expect(dismissNotificationAsync).not.toHaveBeenCalled();

    // Sync permanently deletes m-deleted and broadcasts gmail:messages-deleted.
    emit("gmail:messages-deleted", { accountId: "me@gmail.test", messageIds: ["m-deleted"] });
    await vi.advanceTimersByTimeAsync(1000);

    expect(dismissNotificationAsync).toHaveBeenCalledTimes(1);
    expect(dismissNotificationAsync).toHaveBeenCalledWith("notif-deleted");
    expect(getMessage).not.toHaveBeenCalled();
    stop();
  });
});
