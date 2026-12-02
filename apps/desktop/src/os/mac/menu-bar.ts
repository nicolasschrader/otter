import { Menu, Tray } from "electron";
import { menuBarImage } from "../../resources.ts";
import type { HostOS } from "../types.ts";

let tray: Tray | null = null;

export const menuBar: NonNullable<HostOS["menuBar"]> = {
  show(title, menu) {
    tray ??= new Tray(menuBarImage());
    tray.setTitle(title ? ` ${title}` : "", { fontType: "monospacedDigit" });
    if (menu) tray.setContextMenu(Menu.buildFromTemplate(menu));
  },
  hide() {
    tray?.destroy();
    tray = null;
  },
};
