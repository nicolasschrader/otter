import { describe, expect, it, vi } from "vite-plus/test";

import { appFiles } from "./files.ts";

// iOS reads a file's bytes off the JS thread: a write that deletes it meanwhile fails the read.
const disk = new Map<string, Uint8Array>();
const replaced = new Map<string, number>();
let reading: Promise<void> = Promise.resolve();

vi.mock("expo-file-system", () => {
  class Entry {
    uri: string;
    constructor(...parts: (string | { uri: string })[]) {
      this.uri = parts.map((p) => (typeof p === "string" ? p : p.uri)).join("/");
    }
    get name() {
      return this.uri.split("/").pop()!;
    }
    get parentDirectory() {
      return new Entry(this.uri.split("/").slice(0, -1).join("/"));
    }
    get exists() {
      return disk.has(this.uri);
    }
    create() {}
    async bytes() {
      const at = replaced.get(this.uri) ?? 0;
      await reading;
      const bytes = disk.get(this.uri);
      if (!bytes || (replaced.get(this.uri) ?? 0) !== at) throw new Error("No such file");
      return bytes;
    }
    async write(data: string) {
      disk.set(this.uri, new TextEncoder().encode(data));
    }
    moveSync(to: Entry) {
      replaced.set(to.uri, (replaced.get(to.uri) ?? 0) + 1);
      disk.set(to.uri, disk.get(this.uri)!);
      disk.delete(this.uri);
    }
  }
  return { File: Entry, Directory: Entry, Paths: { document: { uri: "docs" } } };
});

describe("appFiles", () => {
  it("reads a file a write moves over while it's being read", async () => {
    const files = appFiles("otter");
    await files.write("settings.json", '{"usageAnalytics":true}');
    let open!: () => void;
    reading = new Promise((resolve) => (open = resolve));
    const read = files.read("settings.json");
    await files.write("settings.json", '{"usageAnalytics":true,"x":1}');
    open();
    expect(new TextDecoder().decode((await read)!)).toBe('{"usageAnalytics":true,"x":1}');
  });

  it("reads nothing for a file never written", async () => {
    expect(await appFiles("otter").read("missing.json")).toBeNull();
  });
});
