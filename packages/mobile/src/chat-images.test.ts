import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { PastedImage } from "./native.ts";

const native = vi.hoisted(() => ({
  attachableImage: undefined as ((uri: string) => Promise<PastedImage>) | undefined,
  discardPastedImage: undefined as ((uri: string) => void) | undefined,
}));
vi.mock("./native.ts", () => ({ native }));

const disk = vi.hoisted(() => new Set<string>());
vi.mock("expo-file-system", () => ({
  File: class {
    constructor(public uri: string) {}
    get exists() {
      return disk.has(this.uri);
    }
    delete() {
      disk.delete(this.uri);
    }
  },
}));

const { agentImage, discardTemporaryImage } = await import("./chat-images.ts");

const heic = { uri: "file:///picked/IMG_1.HEIC", name: "IMG_1.HEIC", type: "image/heic", size: 9 };

describe("agentImage", () => {
  beforeEach(() => {
    native.attachableImage = undefined;
  });

  it("makes a HEIC or HEIF photo a JPEG, keeping its name", async () => {
    const convert = vi.fn(async () => ({
      uri: "file:///tmp/Pasted/a.jpeg",
      name: "Pasted image.jpeg",
      type: "image/jpeg",
      size: 5,
    }));
    native.attachableImage = convert;
    await expect(agentImage(heic)).resolves.toEqual({
      uri: "file:///tmp/Pasted/a.jpeg",
      name: "IMG_1.jpeg",
      type: "image/jpeg",
      size: 5,
    });
    expect(convert).toHaveBeenCalledWith("file:///picked/IMG_1.HEIC");
    await expect(
      agentImage({ ...heic, name: "scan.heif", type: "application/octet-stream" }),
    ).resolves.toMatchObject({ name: "scan.jpeg", type: "image/jpeg" });
  });

  it("leaves other files, and HEIC where converting fails or in an app built before it", async () => {
    await expect(agentImage(heic)).resolves.toBe(heic);
    const convert = vi.fn(async (): Promise<PastedImage> => {
      throw new Error("Couldn't read that image.");
    });
    native.attachableImage = convert;
    await expect(agentImage(heic)).resolves.toBe(heic);
    const png = { uri: "file:///picked/a.png", name: "a.png", type: "image/png", size: 1 };
    await expect(agentImage(png)).resolves.toBe(png);
    expect(convert).toHaveBeenCalledTimes(1);
  });
});

describe("discardTemporaryImage", () => {
  const app = "file:///var/mobile/Containers/Data/Application/X";
  const pasted = `${app}/tmp/Pasted/0F8E2C1A-3B4D-4E5F-8A9B-1C2D3E4F5A6B.png`;

  beforeEach(() => {
    native.discardPastedImage = undefined;
    disk.clear();
  });

  it("deletes only the UUID-named images the app made in its temporary folder", () => {
    const photo = `${app}/Library/Caches/0F8E2C1A-3B4D-4E5F-8A9B-1C2D3E4F5A6B.png`;
    const named = `${app}/tmp/Pasted/1.png`;
    const nested = `${app}/tmp/Pasted/x/0F8E2C1A-3B4D-4E5F-8A9B-1C2D3E4F5A6B.png`;
    const escaped = `${app}/tmp/Pasted/../../Documents/tmp/Pasted/0F8E2C1A-3B4D-4E5F-8A9B-1C2D3E4F5A6B.png`;
    disk.add(pasted).add(photo).add(named).add(nested).add(escaped);
    for (const uri of [pasted, photo, named, nested, escaped, "data:image/png;base64,AAA", pasted])
      discardTemporaryImage(uri);
    expect([...disk]).toEqual([photo, named, nested, escaped]);
  });

  it("leaves checking the folder to the app where it can", () => {
    const discard = vi.fn();
    native.discardPastedImage = discard;
    disk.add(pasted);
    discardTemporaryImage(pasted);
    discardTemporaryImage(`${app}/tmp/Pasted/1.png`);
    expect(discard.mock.calls).toEqual([[pasted]]);
    expect(disk.has(pasted)).toBe(true);
  });
});
