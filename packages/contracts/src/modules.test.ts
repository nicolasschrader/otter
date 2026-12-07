import { describe, expect, it } from "vite-plus/test";

import {
  BUILTIN_MODULE_MANIFESTS,
  type ModuleManifest,
  type ModuleResolution,
  parseModuleOverrides,
  resolveModuleEnabled,
} from "./modules.ts";

describe("BUILTIN_MODULE_MANIFESTS", () => {
  it("lists each built-in module once, on by default", () => {
    expect(BUILTIN_MODULE_MANIFESTS.map((m) => m.id)).toEqual([
      "mail",
      "calendar",
      "drive",
      "browser",
      "agents",
    ]);
    for (const m of BUILTIN_MODULE_MANIFESTS) expect(m.defaultEnabled).toBe(true);
  });
});

describe("parseModuleOverrides", () => {
  it("reads the stored overrides, skipping what isn't a boolean", () => {
    expect(parseModuleOverrides('{"drive":false,"mail":true,"x":"no"}')).toEqual({
      drive: false,
      mail: true,
    });
  });

  it("is empty for nothing or junk", () => {
    expect(parseModuleOverrides(null)).toEqual({});
    expect(parseModuleOverrides(undefined, null)).toEqual({});
    expect(parseModuleOverrides("{oops", "nope")).toEqual({});
    expect(parseModuleOverrides("[1]", '{"a":1}')).toEqual({});
  });

  it("keeps extensions turned off before modules off, Drive under its module id", () => {
    expect(parseModuleOverrides(null, '["otter-drive","todoist"]')).toEqual({
      "otter-drive": false,
      drive: false,
      todoist: false,
    });
  });

  it("reads the old list only until overrides are first written", () => {
    expect(parseModuleOverrides("{}", '["otter-drive"]')).toEqual({});
    expect(parseModuleOverrides('{"drive":true}', '["otter-drive"]')).toEqual({ drive: true });
  });
});

describe("resolveModuleEnabled", () => {
  const mail: ModuleManifest = { id: "mail", title: "Mail", description: "", home: "INBOX" };
  const input: ModuleResolution = {
    overrides: {},
    labs: () => false,
    entitlements: new Set(),
    track: "stable",
  };

  it("is the manifest's default without a choice", () => {
    expect(resolveModuleEnabled(mail, input)).toBe(true);
    expect(resolveModuleEnabled({ ...mail, defaultEnabled: false }, input)).toBe(false);
  });

  it("is the user's choice", () => {
    expect(resolveModuleEnabled(mail, { ...input, overrides: { mail: false } })).toBe(false);
    expect(
      resolveModuleEnabled(
        { ...mail, defaultEnabled: false },
        { ...input, overrides: { mail: true } },
      ),
    ).toBe(true);
  });

  it("can't be turned off when it isn't toggleable", () => {
    expect(
      resolveModuleEnabled(
        { ...mail, toggleable: false },
        { ...input, overrides: { mail: false } },
      ),
    ).toBe(true);
  });

  it("needs its lab on", () => {
    const gated: ModuleManifest = { ...mail, lab: "sidebar:compact-rail", toggleable: false };
    expect(resolveModuleEnabled(gated, input)).toBe(false);
    expect(resolveModuleEnabled(gated, { ...input, labs: () => true })).toBe(true);
  });

  it("needs its entitlement, whatever else says", () => {
    const paid: ModuleManifest = { ...mail, entitlement: "accounting", toggleable: false };
    expect(resolveModuleEnabled(paid, { ...input, labs: () => true })).toBe(false);
    expect(resolveModuleEnabled(paid, { ...input, entitlements: new Set(["accounting"]) })).toBe(
      true,
    );
    expect(
      resolveModuleEnabled(
        { ...paid, toggleable: true },
        { ...input, entitlements: new Set(["accounting"]), overrides: { mail: false } },
      ),
    ).toBe(false);
  });
});
