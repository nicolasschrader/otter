export type Rect = { x: number; y: number; width: number; height: number };

const GAP = 4;

/** Under the tray icon, centered on it, inside the work area of the display it is on. */
export function popoverBounds(tray: Rect, width: number, height: number, workArea: Rect): Rect {
  const y = Math.max(tray.y + tray.height, workArea.y) + GAP;
  const centered = Math.round(tray.x + tray.width / 2 - width / 2);
  const x = Math.max(workArea.x, Math.min(centered, workArea.x + workArea.width - width));
  const bottom = workArea.y + workArea.height - GAP;
  return { x, y, width, height: Math.max(1, Math.min(Math.round(height), bottom - y)) };
}

/**
 * Whether a press on the tray icon closes the window. Clicking the icon blurs the open window
 * first, which hides it: a press just after that hide meant to close it, not to open it again.
 */
export function pressCloses(visible: boolean, now: number, blurHiddenAt: number): boolean {
  return visible || now - blurHiddenAt < 300;
}

export function msUntilNextMinute(now: number): number {
  return 60_000 - (now % 60_000);
}

/** Where the window opens from a shortcut with no item to open under: the menu bar's right end. */
export function shortcutAnchor(display: { bounds: Rect; workArea: Rect }): Rect {
  const { bounds, workArea } = display;
  return {
    x: bounds.x + bounds.width - GAP,
    y: bounds.y,
    width: 0,
    height: Math.max(0, workArea.y - bounds.y),
  };
}
