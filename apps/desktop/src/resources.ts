import { app, nativeImage, type NativeImage } from "electron";
import { join } from "node:path";
import { isNightlyVersion } from "@otter/shared/release-channel";

const resourcesDir = () =>
  app.isPackaged ? process.resourcesPath : join(app.getAppPath(), "resources");

/** Black on clear, with its @2x beside it: macOS tints it for the menu bar. */
export function menuBarImage(): NativeImage {
  const image = nativeImage.createFromPath(join(resourcesDir(), "menuTemplate.png"));
  image.setTemplateImage(true);
  return image;
}

export function appIconImage(): NativeImage {
  const filename = app.isPackaged
    ? isNightlyVersion(app.getVersion())
      ? "icon-nightly.png"
      : "icon.png"
    : "icon-dev.png";
  return nativeImage.createFromPath(join(resourcesDir(), filename));
}
