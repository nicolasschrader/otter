#!/usr/bin/env node
// Builds a Node-API addon from native/<name>/<name>.m (macOS): `notifier` posts communication
// notifications, `glass` lays Liquid Glass behind a window.
// Prints the path of the built addon on the last line of stdout.

import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { repoRoot } from "./build-translator.ts";

const FRAMEWORKS = {
  notifier: ["AppKit", "Intents", "Security", "UserNotifications"],
  glass: ["AppKit"],
};

export type Addon = keyof typeof FRAMEWORKS;
export const ADDONS = Object.keys(FRAMEWORKS) as Addon[];

export const addonPath = (name: Addon) =>
  NodePath.join(repoRoot, "native", name, ".build", `${name}.node`);

export function buildAddon(name: Addon, { quiet = false } = {}): string {
  const headers = NodePath.resolve(process.execPath, "..", "..", "include", "node");
  if (!NodeFS.existsSync(NodePath.join(headers, "node_api.h"))) {
    throw new Error(`Node-API headers not found in ${headers}.`);
  }
  const output = addonPath(name);
  NodeFS.mkdirSync(NodePath.dirname(output), { recursive: true });
  const args = [
    "clang",
    "-bundle",
    "-undefined",
    "dynamic_lookup",
    "-arch",
    "arm64",
    "-mmacosx-version-min=12.0",
    "-O2",
    "-fobjc-arc",
    "-Wall",
    "-DNAPI_VERSION=8",
    `-I${headers}`,
    ...FRAMEWORKS[name].flatMap((framework) => ["-framework", framework]),
    NodePath.join(repoRoot, "native", name, `${name}.m`),
    "-o",
    output,
  ];
  const result = NodeChildProcess.spawnSync("xcrun", args, {
    stdio: quiet ? "pipe" : "inherit",
    encoding: "utf8",
  });
  if (result.error) throw new Error(`Could not run clang: ${result.error.message}`);
  if (result.status !== 0) {
    throw new Error(`clang failed with exit code ${result.status}.\n${result.stderr ?? ""}`);
  }
  return output;
}

if (import.meta.main) {
  const names = process.argv.slice(2);
  try {
    for (const name of names.length > 0 ? names : ADDONS) {
      if (!ADDONS.includes(name as Addon)) throw new Error(`No addon named ${name}.`);
      console.log(buildAddon(name as Addon));
    }
  } catch (error) {
    console.error(`[build-addon] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
