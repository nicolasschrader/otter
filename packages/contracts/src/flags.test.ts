import { describe, expect, expectTypeOf, it } from "vite-plus/test";

import {
  type FlagDefinition,
  isLabFlagId,
  isVisibleOnTrack,
  LAB_FLAGS,
  LAB_FLAGS_BY_ID,
  type LabFlagValue,
  parseLabValue,
  resolveLabValue,
} from "./flags.ts";

const toggle = LAB_FLAGS_BY_ID["sidebar:compact-rail"];
const select = LAB_FLAGS_BY_ID["browser:new-tab-home"];

describe("LAB_FLAGS", () => {
  it("has unique ids, and select defaults among their options", () => {
    expect(new Set(LAB_FLAGS.map((f) => f.id)).size).toBe(LAB_FLAGS.length);
    for (const flag of LAB_FLAGS as readonly FlagDefinition[])
      expect(parseLabValue(flag, flag.defaultValue)).toBe(flag.defaultValue);
  });

  it("types each flag's value", () => {
    expectTypeOf<LabFlagValue<"sidebar:compact-rail">>().toEqualTypeOf<boolean>();
    expectTypeOf<LabFlagValue<"browser:new-tab-home">>().toEqualTypeOf<"pinned" | "blank">();
  });

  it("knows its ids", () => {
    expect(isLabFlagId("sidebar:compact-rail")).toBe(true);
    expect(isLabFlagId("nope")).toBe(false);
    expect(isLabFlagId("toString")).toBe(false);
  });
});

describe("isVisibleOnTrack", () => {
  it.each([
    ["all", "stable", true],
    ["all", "nightly", true],
    ["all", "dev", true],
    ["nightly", "stable", false],
    ["nightly", "nightly", true],
    ["nightly", "dev", true],
    ["dev", "stable", false],
    ["dev", "nightly", false],
    ["dev", "dev", true],
  ] as const)("%s on %s: %s", (visibility, track, visible) => {
    expect(isVisibleOnTrack(visibility, track)).toBe(visible);
  });
});

describe("parseLabValue", () => {
  it("takes only booleans for a boolean flag", () => {
    expect(parseLabValue(toggle, true)).toBe(true);
    expect(parseLabValue(toggle, false)).toBe(false);
    expect(parseLabValue(toggle, "true")).toBeUndefined();
    expect(parseLabValue(toggle, 1)).toBeUndefined();
  });

  it("takes only an option for a select flag", () => {
    expect(parseLabValue(select, "blank")).toBe("blank");
    expect(parseLabValue(select, "other")).toBeUndefined();
    expect(parseLabValue(select, true)).toBeUndefined();
  });
});

describe("resolveLabValue", () => {
  const base = { userValue: undefined, accountOverrides: {}, track: "stable" } as const;

  it("is the default without a choice", () => {
    expect(resolveLabValue(toggle, base)).toBe(false);
    expect(resolveLabValue(select, base)).toBe("pinned");
  });

  it("is the user's choice when valid", () => {
    expect(resolveLabValue(toggle, { ...base, userValue: true })).toBe(true);
    expect(resolveLabValue(select, { ...base, userValue: "blank" })).toBe("blank");
    expect(resolveLabValue(select, { ...base, userValue: "bogus" })).toBe("pinned");
  });

  it("puts the account's override first, ignoring invalid ones", () => {
    const forced = { ...base, userValue: true, accountOverrides: { [toggle.id]: false } };
    expect(resolveLabValue(toggle, forced)).toBe(false);
    const invalid = { ...base, userValue: true, accountOverrides: { [toggle.id]: "yes" } };
    expect(resolveLabValue(toggle, invalid)).toBe(true);
  });

  it("ignores the user's choice where the flag doesn't show, unless previewing", () => {
    const hidden: FlagDefinition = { ...toggle, visibility: "dev" };
    expect(resolveLabValue(hidden, { ...base, userValue: true })).toBe(false);
    expect(resolveLabValue(hidden, { ...base, userValue: true, track: "dev" })).toBe(true);
    expect(resolveLabValue(hidden, { ...base, userValue: true, previewAllChannels: true })).toBe(
      true,
    );
    expect(
      resolveLabValue(hidden, {
        ...base,
        userValue: false,
        accountOverrides: { [toggle.id]: true },
      }),
    ).toBe(true);
  });
});
