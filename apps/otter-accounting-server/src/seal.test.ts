import { describe, expect, it } from "vite-plus/test";

import { open, seal } from "./seal.ts";

describe("sealing a key a user brings", () => {
  it("opens for the workspace it was sealed for, and no other", async () => {
    const sealed = await seal("secret", "workspace-a", "-----BEGIN PRIVATE KEY-----");
    expect(sealed).not.toContain("PRIVATE KEY");
    expect(await open("secret", "workspace-a", sealed)).toBe("-----BEGIN PRIVATE KEY-----");
    await expect(open("secret", "workspace-b", sealed)).rejects.toThrow("can't be read");
    await expect(open("another secret", "workspace-a", sealed)).rejects.toThrow("can't be read");
  });

  it("never seals the same key the same way twice", async () => {
    expect(await seal("secret", "w", "key")).not.toBe(await seal("secret", "w", "key"));
  });

  it("refuses without the server's secret", async () => {
    await expect(seal(undefined, "w", "key")).rejects.toThrow("no SECRETS_KEY");
  });
});
