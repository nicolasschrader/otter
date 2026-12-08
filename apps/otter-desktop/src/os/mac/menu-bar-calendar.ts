import {
  app,
  BrowserWindow,
  globalShortcut,
  Menu,
  nativeImage,
  powerMonitor,
  screen,
  Tray,
  type Rectangle,
} from "electron";

import { MENU_BAR_SHOWN, MENU_BAR_TICK } from "@otter/contracts";

import { logger } from "../../logger.ts";
import { getPreloadPath, getWindowUrl } from "../../windows/window-paths.ts";
import type { MenuBar, MenuBarHost } from "../types.ts";
import {
  msUntilNextMinute,
  placeholderIcon,
  popoverBounds,
  pressCloses,
} from "./menu-bar-layout.ts";

const WIDTH = 300;

export function menuBarCalendar(host: MenuBarHost): MenuBar {
  // Held here: a tray icon that is garbage collected disappears.
  let tray: Tray | null = null;
  let win: BrowserWindow | null = null;
  let height = 360;
  let pinned = false;
  let anchor: Rectangle | null = null;
  let blurHiddenAt = 0;
  let closesOnClick = false;
  let shortcut: string | null = null;
  let tick: NodeJS.Timeout | null = null;

  const sendTick = () => {
    if (win && !win.webContents.isDestroyed()) win.webContents.send(MENU_BAR_TICK);
  };
  const scheduleTick = () => {
    if (tick) clearTimeout(tick);
    tick = setTimeout(() => {
      sendTick();
      scheduleTick();
    }, msUntilNextMinute(Date.now()));
  };
  const wake = () => {
    sendTick();
    scheduleTick();
  };

  function createWindow(): BrowserWindow {
    const created = new BrowserWindow({
      type: "panel",
      width: WIDTH,
      height,
      show: false,
      frame: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      webPreferences: {
        preload: getPreloadPath(),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: true,
        backgroundThrottling: false,
      },
    });
    host.prepareWindow(created);
    created.on("blur", () => {
      if (pinned || !created.isVisible()) return;
      created.hide();
      blurHiddenAt = Date.now();
    });
    // File > Close (⌘W) would close it: hide it instead, keeping its page loaded.
    created.webContents.on("before-input-event", (event, input) => {
      if (input.type === "keyDown" && input.meta && input.key.toLowerCase() === "w") {
        event.preventDefault();
        created.hide();
      }
    });
    created.on("closed", () => {
      if (win === created) win = null;
    });
    created.loadURL(`${getWindowUrl("index.html")}#/menubar`).catch((error: unknown) => {
      if (!created.isDestroyed()) logger.error("menuBar", "Failed to load the window", error);
    });
    return created;
  }

  function place(): void {
    if (!win || !anchor) return;
    const { workArea } = screen.getDisplayMatching(anchor);
    win.setBounds(popoverBounds(anchor, WIDTH, height, workArea));
  }

  function show(bounds: Rectangle): void {
    win ??= createWindow();
    anchor = bounds;
    place();
    win.show();
    win.focus();
    win.webContents.send(MENU_BAR_SHOWN);
  }

  function hide(): void {
    if (win?.isVisible()) win.hide();
  }

  const toggle = (bounds: Rectangle) => (win?.isVisible() ? hide() : show(bounds));

  function setShortcut(next: string | null): void {
    if (next === shortcut) return;
    if (shortcut) globalShortcut.unregister(shortcut);
    shortcut = null;
    if (!next) return;
    try {
      if (globalShortcut.register(next, () => tray && toggle(tray.getBounds()))) shortcut = next;
      else logger.warn("menuBar", "Shortcut is taken", { shortcut: next });
    } catch (error) {
      logger.warn("menuBar", "Shortcut not registered", { shortcut: next, error: String(error) });
    }
  }

  function enable(): void {
    const icon = placeholderIcon();
    const image = nativeImage.createFromBitmap(icon.bitmap, {
      width: icon.size,
      height: icon.size,
      scaleFactor: 2,
    });
    image.setTemplateImage(true);
    tray = new Tray(image);
    tray.setIgnoreDoubleClickEvents(true);
    tray.on("mouse-down", () => {
      closesOnClick = pressCloses(win?.isVisible() ?? false, Date.now(), blurHiddenAt);
    });
    tray.on("click", (_event, bounds) => {
      if (closesOnClick) hide();
      else show(bounds.width > 0 ? bounds : tray!.getBounds());
    });
    tray.on("right-click", () => {
      hide();
      tray?.popUpContextMenu(
        Menu.buildFromTemplate([
          { label: `Open ${app.getName()}`, click: host.openApp },
          { label: "Calendar Settings…", click: host.openCalendarSettings },
          { type: "separator" },
          { role: "quit" },
        ]),
      );
    });
    win = createWindow();
    scheduleTick();
    powerMonitor.on("resume", wake);
    powerMonitor.on("unlock-screen", wake);
  }

  function disable(): void {
    setShortcut(null);
    if (tick) clearTimeout(tick);
    tick = null;
    powerMonitor.off("resume", wake);
    powerMonitor.off("unlock-screen", wake);
    win?.destroy();
    win = null;
    tray?.destroy();
    tray = null;
    pinned = false;
  }

  app.on("will-quit", disable);

  return {
    configure({ enabled, shortcut: next }) {
      if (enabled && !tray) enable();
      if (!enabled && tray) disable();
      if (enabled) setShortcut(next);
    },
    setTray({ image, title, tooltip }) {
      if (!tray) return;
      const base64 = image?.match(/^data:image\/png;base64,(.+)$/)?.[1];
      const icon = base64
        ? nativeImage.createFromBuffer(Buffer.from(base64, "base64"), { scaleFactor: 2 })
        : nativeImage.createEmpty();
      icon.setTemplateImage(true);
      tray.setImage(icon);
      tray.setTitle(title, { fontType: "monospacedDigit" });
      tray.setToolTip(tooltip);
    },
    setHeight(next) {
      height = next;
      if (win?.isVisible()) place();
    },
    setPinned(next) {
      pinned = next;
    },
    hide,
    openInApp(href) {
      if (!tray) return;
      host.openPlace(href);
      if (!pinned) hide();
    },
  };
}
