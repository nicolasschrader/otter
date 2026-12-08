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

/** A 16pt calendar outline at 2x (BGRA, black on clear), shown until the window draws the icon. */
export function placeholderIcon(): { bitmap: Buffer; size: number } {
  const size = 32;
  const bitmap = Buffer.alloc(size * size * 4);
  for (let y = 2; y < 30; y++) {
    for (let x = 3; x < 29; x++) {
      const edge = x < 5 || x >= 27 || y < 4 || y >= 28;
      const header = y < 10;
      if (edge || header) bitmap[(y * size + x) * 4 + 3] = 255;
    }
  }
  return { bitmap, size };
}
