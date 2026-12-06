import { app, screen, type BrowserWindow, type Rectangle } from "electron";
import * as fs from "node:fs";
import * as path from "node:path";

type SavedFrame = Rectangle & { maximized?: boolean };

const SAVE_DELAY_MS = 400;

let cachedFrames: Record<string, SavedFrame> | null = null;
let cachedOpenWindows: number[] | null = null;

function stateFile(): string {
  return path.join(app.getPath("userData"), "window-state.json");
}

function readAll(): Record<string, SavedFrame> {
  if (cachedFrames) return cachedFrames;
  try {
    cachedFrames = JSON.parse(fs.readFileSync(stateFile(), "utf-8")) as Record<string, SavedFrame>;
  } catch {
    cachedFrames = {};
  }
  return cachedFrames;
}

function sameFrame(a: SavedFrame | undefined, b: SavedFrame): boolean {
  return (
    !!a &&
    a.x === b.x &&
    a.y === b.y &&
    a.width === b.width &&
    a.height === b.height &&
    Boolean(a.maximized) === Boolean(b.maximized)
  );
}

function isVisible(frame: Rectangle): boolean {
  return screen.getAllDisplays().some(({ workArea }) => {
    const overlapX =
      Math.min(frame.x + frame.width, workArea.x + workArea.width) - Math.max(frame.x, workArea.x);
    const overlapY =
      Math.min(frame.y + frame.height, workArea.y + workArea.height) -
      Math.max(frame.y, workArea.y);
    return overlapX >= 100 && overlapY >= 50;
  });
}

export function savedFrame(key: string): SavedFrame | null {
  const frame = readAll()[key];
  if (!frame || typeof frame.width !== "number" || !isVisible(frame)) return null;
  return frame;
}

const pendingFlushes = new Map<BrowserWindow, () => void>();

export function flushWindowFrames(): void {
  for (const flush of pendingFlushes.values()) flush();
}

export function trackFrame(key: string, win: BrowserWindow): void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const save = (sync = false) => {
    timer = null;
    if (win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return;
    const all = readAll();
    const next: SavedFrame = { ...win.getNormalBounds(), maximized: win.isMaximized() };
    if (sameFrame(all[key], next)) return;
    all[key] = next;
    const body = JSON.stringify(all, null, 2);
    if (sync) {
      try {
        fs.writeFileSync(stateFile(), body);
      } catch {
        // Losing a window position is not worth surfacing.
      }
      return;
    }
    void fs.promises.writeFile(stateFile(), body).catch(() => {});
  };
  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => save(false), SAVE_DELAY_MS);
  };
  pendingFlushes.set(win, () => {
    if (timer) clearTimeout(timer);
    save(true);
  });
  win.on("resize", schedule);
  win.on("move", schedule);
  win.on("close", () => {
    if (timer) clearTimeout(timer);
    save(false);
  });
  win.on("closed", () => {
    pendingFlushes.delete(win);
  });
}

function openFile(): string {
  return path.join(app.getPath("userData"), "open-windows.json");
}

export function savedOpenWindows(): number[] {
  if (cachedOpenWindows) return [...cachedOpenWindows];
  try {
    const saved: unknown = JSON.parse(fs.readFileSync(openFile(), "utf-8"));
    if (Array.isArray(saved)) {
      const keys = saved.filter((key): key is number => Number.isInteger(key) && key >= 0);
      if (keys.length > 0) {
        cachedOpenWindows = [...new Set(keys)];
        return [...cachedOpenWindows];
      }
    }
  } catch {
    // First launch.
  }
  cachedOpenWindows = [0];
  return [0];
}

export function saveOpenWindows(keys: number[]): void {
  if (
    cachedOpenWindows &&
    cachedOpenWindows.length === keys.length &&
    cachedOpenWindows.every((k, i) => k === keys[i])
  ) {
    return;
  }
  cachedOpenWindows = [...keys];
  void fs.promises.writeFile(openFile(), JSON.stringify(keys)).catch(() => {});
}
