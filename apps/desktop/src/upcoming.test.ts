import { describe, expect, it, vi } from "vite-plus/test";
import type { UpcomingEvent } from "@otter/contracts";
import { menuBarItems, menuBarTitle } from "./upcoming.ts";

const NOW = new Date(2026, 11, 2, 9, 0).getTime();
const at = (hour: number, minute = 0, day = 0) =>
  new Date(2026, 11, 2 + day, hour, minute).getTime();
const event = (title: string, start: number, end: number, meetingLink: string | null = null) =>
  ({
    title,
    startMs: start,
    endMs: end,
    meetingLink,
    ref: { accountId: "me@work.com", calendarId: "primary", id: title, startMs: start },
  }) satisfies UpcomingEvent;

const standup = event("Standup", at(9, 30), at(9, 45), "https://meet.google.com/abc-defg-hij");
const review = event("Design review", at(14), at(15));
const planning = event("Quarter planning with the whole product team", at(10, 0, 1), at(11, 0, 1));

describe("the menu bar", () => {
  const HOURS_12 = 12 * 3_600_000;

  it("counts down to the next meeting, then how long is left of it", () => {
    expect(menuBarTitle([standup, review], NOW, HOURS_12)).toBe("Standup in 30m");
    expect(menuBarTitle([standup, review], at(9, 40), HOURS_12)).toBe("Standup · 5m left");
    expect(menuBarTitle([standup, review], at(11, 15), HOURS_12)).toBe("Design review in 2h 45m");
    expect(menuBarTitle([review], at(13), HOURS_12)).toBe("Design review in 1h");
  });

  it("says nothing until a meeting is within the hours set, and shortens a long title", () => {
    expect(menuBarTitle([planning], at(16), HOURS_12)).toBe("");
    expect(menuBarTitle([planning], at(23), HOURS_12)).toBe("Quarter planning with t… in 11h");
    expect(menuBarTitle([review], at(10), 3_600_000)).toBe("");
    expect(menuBarTitle([review], at(13), 3_600_000)).toBe("Design review in 1h");
  });

  it("lists today's left and tomorrow's, opening one or joining its call", () => {
    const open = vi.fn();
    const join = vi.fn();
    const items = menuBarItems([standup, review, planning], NOW, { open, join });
    expect(items.map((i) => i.label ?? i.type)).toEqual([
      "Today",
      expect.stringMatching(/9:30.*Standup$/),
      "Join Google Meet",
      expect.stringMatching(/2:00.*Design review$/),
      "separator",
      "Tomorrow",
      expect.stringMatching(/10:00.*Quarter planning/),
    ]);
    (items[1]!.click as () => void)();
    expect(open).toHaveBeenCalledWith(standup);
    (items[2]!.click as () => void)();
    expect(join).toHaveBeenCalledWith(standup.meetingLink);
  });

  it("says when there's nothing left today", () => {
    const items = menuBarItems([standup], at(10), { open: vi.fn(), join: vi.fn() });
    expect(items.map((i) => [i.label, i.enabled])).toEqual([
      ["Today", false],
      ["No more events", false],
    ]);
  });
});
