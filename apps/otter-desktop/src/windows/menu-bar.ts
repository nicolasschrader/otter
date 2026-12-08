import { hostOS } from "../os/index.ts";
import { addContextMenu } from "./context-menu.ts";
import { focusMainWindow, openLinksExternally, showPlace } from "./main-window.ts";
import { setSettingsTarget } from "./settings-window.ts";

export const menuBar =
  hostOS.menuBarCalendar?.({
    openApp: () => void focusMainWindow(),
    openCalendarSettings: async () => {
      setSettingsTarget({ pane: "calendar" });
      (await focusMainWindow()).webContents.send("settings:open");
    },
    openPlace: (href) => void showPlace(href),
    prepareWindow(win) {
      hostOS.prepareWindow(win);
      openLinksExternally(win);
      addContextMenu(win);
    },
  }) ?? null;
