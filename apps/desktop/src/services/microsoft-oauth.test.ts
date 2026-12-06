import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const { requestMain, stateDir } = vi.hoisted(() => ({
  requestMain: vi.fn(),
  stateDir: { path: "" },
}));

vi.mock("../main-link.ts", () => ({ requestMain }));
vi.mock("../backend-protocol.ts", () => ({ appInfo: () => ({ stateDir: stateDir.path }) }));

import { MICROSOFT_AUTHORITY } from "@otter/contracts";
import { GRAPH_ME_URL } from "@otter/core";

import { microsoftAuth } from "./microsoft-oauth.ts";

const realFetch = globalThis.fetch;
let authorized = "";
const tokenScopes: string[] = [];

beforeEach(async () => {
  process.env.OTTER_MICROSOFT_CLIENT_ID = "client";
  stateDir.path = await fs.mkdtemp(path.join(os.tmpdir(), "microsoft-oauth-"));
  tokenScopes.length = 0;
  requestMain.mockImplementation(async (kind: string, params: { url?: string; text?: string }) => {
    if (kind === "seal") return params.text;
    if (kind === "openExternal") {
      const consent = new URL(params.url!).searchParams;
      authorized = consent.get("scope") ?? "";
      await realFetch(`${consent.get("redirect_uri")}?state=${consent.get("state")}&code=code`);
    }
  });
  vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === `${MICROSOFT_AUTHORITY}/token`) {
      tokenScopes.push(new URLSearchParams(String(init?.body)).get("scope") ?? "");
      return Response.json({ access_token: "access", refresh_token: "refresh", expires_in: 3600 });
    }
    if (url.startsWith(GRAPH_ME_URL.split("?")[0]!)) {
      return Response.json({ mail: "me@contoso.test", displayName: "Me" });
    }
    if (url.startsWith("http://127.0.0.1:")) return realFetch(input, init);
    throw new Error(`Unexpected request: ${url}`);
  });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await fs.rm(stateDir.path, { recursive: true, force: true });
});

it("asks Microsoft only for the services chosen, at sign-in and on every refresh", async () => {
  await expect(microsoftAuth.addAccount("me@contoso.test", ["calendar"])).resolves.toMatchObject({
    email: "me@contoso.test",
  });
  await microsoftAuth.getAccessToken("me@contoso.test", { forceRefresh: true });
  for (const scope of [authorized, ...tokenScopes]) {
    expect(scope).toContain("Calendars.ReadWrite");
    expect(scope).not.toContain("Mail.");
  }
  expect(tokenScopes).toHaveLength(2);
});
