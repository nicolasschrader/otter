import { app, type BrowserWindow } from "electron";
import { existsSync } from "node:fs";
import path from "node:path";

import { logger } from "../../logger.ts";

type GlassAddon = { supported(): boolean; attach(handle: Buffer): boolean };

function addonPath(): string {
  if (app.isPackaged) return path.join(process.resourcesPath, "bin", "glass.node");
  return path.resolve(__dirname, "..", "..", "..", "native", "glass", ".build", "glass.node");
}

let addon: GlassAddon | null | undefined;

function glassAddon(): GlassAddon | null {
  if (addon !== undefined) return addon;
  addon = null;
  const file = addonPath();
  if (!existsSync(file)) return null;
  try {
    const module = { exports: {} as GlassAddon };
    process.dlopen(module, file);
    if (module.exports.supported()) addon = module.exports;
  } catch (error) {
    logger.error("window", "the glass addon failed to load", error);
  }
  return addon;
}

/** Liquid Glass behind the page (native/glass, macOS 26); before it, the sidebar's vibrancy. */
export function addWindowGlass(win: BrowserWindow): void {
  if (glassAddon()?.attach(win.getNativeWindowHandle())) return;
  win.setVibrancy("sidebar");
}
