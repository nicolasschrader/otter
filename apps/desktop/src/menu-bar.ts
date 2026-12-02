import { shell, type MenuItemConstructorOptions } from "electron";
import type { UpcomingEvent } from "@otter/contracts";
import { logger } from "./logger.ts";
import { hostOS } from "./os/index.ts";
import { menuBarItems, menuBarTitle } from "./upcoming.ts";
import { focusMainWindow } from "./windows/main-window.ts";

let events: UpcomingEvent[] = [];
let enabled = false;
let withinHours = 12;
let shownMenu = "";
let tick: ReturnType<typeof setTimeout> | undefined;

/** In the browser, which hands Zoom and Teams links to their apps. */
export function openMeeting(link: string): Promise<void> {
  if (!/^https:\/\//i.test(link)) return Promise.resolve();
  return shell
    .openExternal(link)
    .catch((error: unknown) => logger.error("menu-bar", "opening the meeting failed", error));
}

export function setUpcomingEvents(next: UpcomingEvent[]): void {
  events = next;
  render();
}

export function setMenuBarEnabled(on: boolean): void {
  enabled = on;
  render();
}

export function setMenuBarHours(hours: number): void {
  withinHours = hours;
  render();
}

const actions = {
  open: (event: UpcomingEvent) =>
    void focusMainWindow().then((win) => win.webContents.send("calendar:openEvent", event.ref)),
  join: (link: string) => void openMeeting(link),
};

/**
 * The title counts down by the minute; the menu is rebuilt only when what it lists changes.
 * With no meeting in the hours set there's nothing to say: the item goes until there's one.
 */
function render(): void {
  const menuBar = hostOS.menuBar;
  if (!menuBar) return;
  clearTimeout(tick);
  if (!enabled) {
    shownMenu = "";
    menuBar.hide();
    return;
  }
  const now = Date.now();
  tick = setTimeout(render, 60_000 - (now % 60_000) + 50);
  const title = menuBarTitle(events, now, withinHours * 3_600_000);
  if (!title) {
    shownMenu = "";
    menuBar.hide();
    return;
  }
  const items = menuBarItems(events, now, actions);
  // What it says and what each item opens.
  const key = JSON.stringify([items.map((item: MenuItemConstructorOptions) => item.label), events]);
  menuBar.show(title, key === shownMenu ? null : items);
  shownMenu = key;
}
