import { native } from "./native.ts";

// As the web app makes them (apps/otter-web's chat-attachments.tsx).
const MAX_SIDE = 240;

/**
 * A small JPEG of the image at a `file://` or `data:` URL, as a data URL, for its message to
 * keep; none when it can't be made. Never fails: the image attaches without one.
 */
export async function imageThumbnail(url: string): Promise<string | undefined> {
  try {
    return (await native.makeImageThumbnail?.(url, MAX_SIDE)) ?? undefined;
  } catch {
    return undefined;
  }
}
