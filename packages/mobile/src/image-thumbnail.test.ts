import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const native = vi.hoisted(() => ({
  makeImageThumbnail: undefined as
    | ((uri: string, maxSide: number) => Promise<string | null>)
    | undefined,
}));
vi.mock("./native.ts", () => ({ native }));

const { imageThumbnail } = await import("./image-thumbnail.ts");

describe("imageThumbnail", () => {
  beforeEach(() => {
    native.makeImageThumbnail = undefined;
  });

  it("asks iOS for a JPEG at most 240 points on a side", async () => {
    const make = vi.fn(async () => "data:image/jpeg;base64,AAA");
    native.makeImageThumbnail = make;
    await expect(imageThumbnail("file:///tmp/Photo.jpg")).resolves.toBe(
      "data:image/jpeg;base64,AAA",
    );
    expect(make).toHaveBeenCalledWith("file:///tmp/Photo.jpg", 240);
  });

  it("has none for what isn't an image, when making one fails, or in an app built before it", async () => {
    await expect(imageThumbnail("file:///tmp/a.png")).resolves.toBeUndefined();
    native.makeImageThumbnail = async () => null;
    await expect(imageThumbnail("file:///tmp/a.txt")).resolves.toBeUndefined();
    native.makeImageThumbnail = async () => {
      throw new Error("Decoding failed");
    };
    await expect(imageThumbnail("data:image/png;base64,AAA")).resolves.toBeUndefined();
  });
});
