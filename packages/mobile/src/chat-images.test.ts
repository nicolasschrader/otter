import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { PastedImage } from "./native.ts";

const native = vi.hoisted(() => ({
  attachableImage: undefined as ((uri: string) => Promise<PastedImage>) | undefined,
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
  it("deletes only the images the app made in its temporary folder", () => {
    const pasted = "file:///var/mobile/Containers/Data/Application/X/tmp/Pasted/1.png";
    const photo = "file:///var/mobile/Containers/Data/Application/X/Library/Caches/1.png";
    disk.add(pasted).add(photo);
    discardTemporaryImage(pasted);
    discardTemporaryImage(photo);
    discardTemporaryImage("data:image/png;base64,AAA");
    discardTemporaryImage(pasted);
    expect([...disk]).toEqual([photo]);
  });
});
