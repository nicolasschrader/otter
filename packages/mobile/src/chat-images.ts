import { File } from "expo-file-system";

import { native, type PastedImage } from "./native.ts";

const HEIF = /^image\/hei[cf]/i;
const HEIF_NAME = /\.hei[cf]$/i;
// ChatImages.swift writes them there.
const TEMPORARY = /\/tmp\/Pasted\/[^/]+$/;

/**
 * A picked photo or file as agents take it: a HEIC or HEIF image made a JPEG (or PNG) in the
 * app's temporary folder, anything else as it came, and as it came where that fails or in an
 * app built before it.
 */
export async function agentImage<F extends PastedImage>(file: F): Promise<F> {
  if (!native.attachableImage || !(HEIF.test(file.type) || HEIF_NAME.test(file.name))) return file;
  try {
    const image = await native.attachableImage(file.uri);
    const ext = image.name.slice(image.name.lastIndexOf("."));
    const base = file.name.replace(HEIF_NAME, "") || "Photo";
    return { ...file, ...image, name: `${base}${ext}` };
  } catch {
    return file;
  }
}

/** Deletes a pasted or converted image the app made for the composer, once it's done with it. */
export function discardTemporaryImage(uri: string): void {
  if (!uri.startsWith("file://") || !TEMPORARY.test(uri)) return;
  try {
    const file = new File(uri);
    if (file.exists) file.delete();
  } catch {}
}
