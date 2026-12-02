import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { CalendarEvent } from "../providers/provider.ts";

const notify = vi.fn();
let events: CalendarEvent[] = [];
let shared: CalendarEvent[] = [];
let shown: Record<string, boolean> = {};
let reminders = true;

vi.mock("../platform.ts", () => ({ platform: () => ({ notify }) }));
vi.mock("./settings-store.ts", () => ({
  getSettings: async () => ({ calendarReminders: reminders }),
  onSettingsChanged: () => {},
}));
vi.mock("./account-store.ts", () => ({
  listAccounts: async () => [{ id: "me@work.com", email: "me@work.com", name: "work" }],
}));
vi.mock("./mail-sync.ts", () => ({ turnedOffMailboxes: () => new Set() }));
vi.mock("./notifier.ts", () => ({ accountLabel: (a: { name: string }) => a.name }));
vi.mock("../providers/index.ts", () => ({ capabilitiesOf: () => ({ calendar: true }) }));
vi.mock("./calendar-sync.ts", () => ({ onCalendarChanged: () => {} }));
vi.mock("./preferences.ts", () => ({
  getUiPreferences: async () => ({ "calendar:shown": JSON.stringify(shown) }),
  onUiPreferencesChanged: () => () => {},
}));
vi.mock("./calendar-store.ts", () => ({
  getList: () => ({
    calendars: [
      { id: "primary", hiddenByDefault: false, owned: true },
      { id: "colleague", hiddenByDefault: false, owned: false },
      { id: "holidays", hiddenByDefault: true, owned: true },
    ],
    syncedAt: 0,
  }),
  eventsIn: (_: string, calendarId: string) =>
    calendarId === "holidays"
      ? [event("Holiday", 12)]
      : calendarId === "colleague"
        ? shared
        : events,
}));

const { checkReminders } = await import("./calendar-reminders.ts");

const NOW = Date.parse("2026-11-23T09:00:00Z");
const event = (title: string, inMinutes: number, extra: Partial<CalendarEvent> = {}) =>
  ({
    id: title,
    title,
    start: new Date(NOW + inMinutes * 60_000).toISOString(),
    end: new Date(NOW + (inMinutes + 30) * 60_000).toISOString(),
    allDay: false,
    location: null,
    status: "confirmed",
    response: "accepted",
    ...extra,
  }) as CalendarEvent;

afterEach(() => {
  notify.mockReset();
  events = [];
  shared = [];
  shown = {};
  reminders = true;
  vi.useRealTimers();
});

describe("calendar reminders", () => {
  it("reminds 10 minutes before, once, for events you're going to", async () => {
    vi.useFakeTimers({ now: NOW });
    events = [
      event("Standup", 12, { location: "Room 4" }),
      event("Declined", 12, { response: "declined" }),
      event("Off site", 12, { allDay: true }),
    ];
    await checkReminders(NOW);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(notify).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith({
      category: "calendar",
      title: "Calendar · work",
      subtitle: "Standup",
      body: "In 10 minutes · Room 4",
    });

    await checkReminders(Date.now());
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("says nothing with reminders off", async () => {
    vi.useFakeTimers({ now: NOW });
    reminders = false;
    events = [event("Review", 5)];
    await checkReminders(NOW);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(notify).not.toHaveBeenCalled();
  });

  it("reminds only of your own calendars' events, not a colleague's shared with you", async () => {
    vi.useFakeTimers({ now: NOW });
    shared = [event("Their 1:1", 12)];
    await checkReminders(NOW);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(notify).not.toHaveBeenCalled();
  });

  it("follows what the Calendar turned on and off", async () => {
    vi.useFakeTimers({ now: NOW });
    events = [event("Retro", 12)];
    shown = { "me@work.com|primary": false, "me@work.com|holidays": true };
    await checkReminders(NOW);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ subtitle: "Holiday" }));
  });

  it("says nothing of a mailbox whose group is hidden", async () => {
    vi.useFakeTimers({ now: NOW });
    events = [event("Planning", 12)];
    shown = { "group:me@work.com": false };
    await checkReminders(NOW);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(notify).not.toHaveBeenCalled();
  });
});
