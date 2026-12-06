import { test } from "node:test";
import * as assert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { readChangelog, writeChangelog } from "./changelog.ts";

test("writes the changelog page and copies its images", () => {
  const entries = readChangelog();
  assert.ok(entries.length > 0);

  const dist = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "otter-website-changelog-"));
  try {
    writeChangelog(dist);
    const html = NodeFS.readFileSync(
      NodePath.join(dist, "mail", "changelog", "index.html"),
      "utf8",
    );
    assert.ok(html.includes(`id="${entries[0]!.version}"`));
    const images = NodeFS.readdirSync(NodePath.join(dist, "mail", "changelog", "images"));
    assert.ok(images.length > 0);
  } finally {
    NodeFS.rmSync(dist, { recursive: true, force: true });
  }
});
