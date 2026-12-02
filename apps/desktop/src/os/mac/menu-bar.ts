import { Menu, Tray, nativeImage } from "electron";
import type { HostOS } from "../types.ts";

let tray: Tray | null = null;

/** Text only, as Notion Calendar's: no icon taking room beside it. */
export const menuBar: NonNullable<HostOS["menuBar"]> = {
  show(title, menu) {
    tray ??= new Tray(nativeImage.createEmpty());
    tray.setTitle(title, { fontType: "monospacedDigit" });
    if (menu) tray.setContextMenu(Menu.buildFromTemplate(menu));
  },
  hide() {
    tray?.destroy();
    tray = null;
  },
};
