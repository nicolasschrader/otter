/**
 * The menu bar calendar (Mac): main owns the tray icon and the small window under it;
 * that window (the `/menubar` route) draws the icon and says what the tray shows.
 */

/** Renderer → main: what the tray shows. */
export const MENU_BAR_SET_TRAY = "menuBar:setTray";
export type MenuBarTray = {
  /** A PNG data URL drawn at 2x for an 18pt-high template image, or null for no icon. */
  image: string | null;
  /** Text beside the icon (the custom clock), empty for none. */
  title: string;
  /** Hover text: the full date. */
  tooltip: string;
};

/** Renderer → main: the window's content height in CSS pixels, so it fits without scrolling. */
export const MENU_BAR_SET_HEIGHT = "menuBar:setHeight";
export type MenuBarHeight = { height: number };

/** Renderer → main: keep the window open when it loses focus. */
export const MENU_BAR_SET_PINNED = "menuBar:setPinned";
export type MenuBarPinned = { pinned: boolean };

/** Renderer → main: close the window (Escape). */
export const MENU_BAR_HIDE = "menuBar:hide";

/** Renderer → main: show this place (a hash route, "/calendar/day?date=…") in the main window. */
export const MENU_BAR_OPEN_IN_APP = "menuBar:openInApp";
export type MenuBarOpenInApp = { href: string };

/** Main → renderer: the window was just shown (it opens on today, unless a new event is being written). */
export const MENU_BAR_SHOWN = "menuBar:shown";

/** Main → renderer: a new minute began, or the Mac woke or was unlocked: redraw the tray. */
export const MENU_BAR_TICK = "menuBar:tick";
