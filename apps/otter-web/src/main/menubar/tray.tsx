import { useEffect, useRef, useState } from "react";
import { MENU_BAR_SET_TRAY, MENU_BAR_TICK, type MenuBarTray } from "@otter/contracts";
import type { CalEvent } from "../calendar/api";
import { MINUTE } from "../calendar/dates";
import { useCalendarPreferences } from "../calendar/preferences";
import { features } from "../features";
import { clockShowsSeconds, formatClock } from "./clock-format";
import { playChime } from "./sounds";
import { tellMain } from "./to-main";
import { drawTrayIcon, iconText, meetingSoon } from "./tray-icon";

/**
 * The time the tray shows: main says when a minute begins (and when the Mac wakes); a clock
 * with seconds, or a running timer, counts each second here. Without main (the web), a timer.
 */
function useTrayNow(everySecond: boolean): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const update = () => setNow(new Date());
    const stops: (() => void)[] = [];
    if (features.menuBarCalendar) stops.push(window.desktopBridge.on(MENU_BAR_TICK, update));
    if (everySecond) {
      const timer = setInterval(update, 1000);
      stops.push(() => clearInterval(timer));
    } else if (!features.menuBarCalendar) {
      let timer: ReturnType<typeof setTimeout>;
      const next = () => {
        timer = setTimeout(
          () => {
            update();
            next();
          },
          MINUTE - (Date.now() % MINUTE),
        );
      };
      next();
      stops.push(() => clearTimeout(timer));
    }
    update();
    return () => stops.forEach((stop) => stop());
  }, [everySecond]);
  return now;
}

const remaining = (ms: number) => {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};

/** Draws the menu bar's icon and text, and sends them to main when they change. */
export function Tray({ events, timerEnd }: { events: CalEvent[]; timerEnd: number | null }) {
  const prefs = useCalendarPreferences();
  const now = useTrayNow(timerEnd !== null || clockShowsSeconds(prefs.menuBarClock));
  const clock = timerEnd !== null ? remaining(timerEnd - now.getTime()) : prefs.menuBarClock;
  const title = timerEnd !== null ? clock : clock ? formatClock(clock, now) : "";
  // With no icon and no text there would be nothing to click.
  const style = prefs.menuBarIcon === "none" && !title ? "outline" : prefs.menuBarIcon;
  const meeting = prefs.menuBarMeetingDot && meetingSoon(events, now.getTime());
  const image = drawTrayIcon(
    style,
    iconText(now, prefs.menuBarMonth, prefs.menuBarWeekday),
    meeting,
  );
  const tooltip = now.toLocaleDateString(undefined, { dateStyle: "full" });

  const sent = useRef("");
  useEffect(() => {
    const tray: MenuBarTray = { image, title, tooltip };
    const key = JSON.stringify(tray);
    if (key === sent.current) return;
    sent.current = key;
    tellMain(MENU_BAR_SET_TRAY, tray);
  }, [image, title, tooltip]);

  const hour = now.getMinutes() === 0 ? now.getHours() : null;
  // Not on opening at the top of the hour: only when the hour comes.
  const chimed = useRef(hour);
  useEffect(() => {
    if (hour === null) {
      chimed.current = null;
      return;
    }
    if (!prefs.menuBarChime || chimed.current === hour) return;
    chimed.current = hour;
    playChime();
  }, [hour, prefs.menuBarChime]);
  return null;
}
