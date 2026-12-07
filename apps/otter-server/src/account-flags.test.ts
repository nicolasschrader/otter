import { describe, expect, it } from "vite-plus/test";

import { accountFlags } from "./account-flags.ts";

describe("accountFlags", () => {
  it("gives nothing without the variable, or when it can't be read", () => {
    expect(accountFlags(undefined, "a@x.com")).toEqual({});
    expect(accountFlags("", "a@x.com")).toEqual({});
    expect(accountFlags("{not json", "a@x.com")).toEqual({});
    expect(accountFlags('{"a@x.com": {"flags": {"x": 1}}}', "a@x.com")).toEqual({});
  });

  it("gives nothing to an account it doesn't name", () => {
    expect(accountFlags('{"b@x.com": {"entitlements": ["accounting"]}}', "a@x.com")).toEqual({});
  });

  it("lays the account's own over everyone's, and joins entitlements", () => {
    const raw = JSON.stringify({
      "*": {
        flags: { "sidebar:compact-rail": true, "browser:new-tab-home": "blank" },
        entitlements: ["a"],
      },
      "A@X.com": { flags: { "sidebar:compact-rail": false }, entitlements: ["a", "b"] },
    });
    expect(accountFlags(raw, "a@x.com")).toEqual({
      flags: { "sidebar:compact-rail": false, "browser:new-tab-home": "blank" },
      entitlements: ["a", "b"],
    });
    expect(accountFlags(raw, "c@x.com")).toEqual({
      flags: { "sidebar:compact-rail": true, "browser:new-tab-home": "blank" },
      entitlements: ["a"],
    });
  });
});
