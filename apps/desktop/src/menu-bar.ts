import { shell, type MenuItemConstructorOptions } from "electron";
import type { UpcomingEvent } from "@otter/contracts";
import { logger } from "./logger.ts";
import { hostOS } from "./os/index.ts";
import { menuBarItems, menuBarTitle } from "./upcoming.ts";
import { focusMainWindow } from "./windows/main-window.ts";

let events: UpcomingEvent[] = [];
let enabled = false;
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

const actions = {
  open: (event: UpcomingEvent) =>
    void focusMainWindow().then((win) => win.webContents.send("calendar:openEvent", event.ref)),
  join: (link: string) => void openMeeting(link),
};

/** The title counts down by the minute; the menu is rebuilt only when what it lists changes. */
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
  const items = menuBarItems(events, now, actions);
  // What it says and what each item opens.
  const key = JSON.stringify([items.map((item: MenuItemConstructorOptions) => item.label), events]);
  menuBar.show(menuBarTitle(events, now), key === shownMenu ? null : items);
  shownMenu = key;
  tick = setTimeout(render, 60_000 - (now % 60_000) + 50);
}
