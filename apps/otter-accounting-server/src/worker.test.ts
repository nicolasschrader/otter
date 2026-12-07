import { readFileSync, readdirSync } from "node:fs";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import type { Entry, Import, Overview, Workspace } from "@otter/contracts/accounting";

const origin = "https://accounting.otterware.app";
const accounts = "https://accounts.otterware.app/v1/auth";
const DAY = 86_400_000;

/** Otter sessions, as Otter Accounts would answer for them. */
const otterSessions: Record<string, { id: string; name: string; expiresIn: number }> = {
  "otter-robin": { id: "user-robin", name: "Robin", expiresIn: 30 * DAY },
  "otter-sam": { id: "user-sam", name: "Sam", expiresIn: 30 * DAY },
  "otter-lapsed": { id: "user-lapsed", name: "Lapsed", expiresIn: -1 },
};

let runtime: Miniflare;

beforeAll(async () => {
  const bundle = await build({
    entryPoints: ["src/worker.ts"],
    bundle: true,
    write: false,
    format: "esm",
    platform: "node",
    target: "es2023",
    external: ["cloudflare:workers", "node:*"],
    conditions: ["workerd", "worker", "browser"],
  });
  runtime = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: bundle.outputFiles[0]!.text,
      compatibilityDate: "2026-09-01",
      compatibilityFlags: ["nodejs_compat"],
      d1Databases: { DB: "directory" },
      durableObjects: { WORKSPACE: { className: "WorkspaceLedger", useSQLite: true } },
      bindings: { OTTER_AUTH_URL: accounts },
      outboundService: (request: Request) => {
        if (request.url !== `${accounts}/get-session`) return new Response(null, { status: 404 });
        const found = otterSessions[request.headers.get("authorization")?.slice(7) ?? ""];
        if (!found) return new Response(null, { status: 401 });
        return Response.json({
          user: {
            id: found.id,
            name: found.name,
            email: `${found.name.toLowerCase()}@example.com`,
            emailVerified: true,
          },
          session: { expiresAt: new Date(Date.now() + found.expiresIn).toISOString() },
        });
      },
    }),
  );
  const db = await runtime.getD1Database("DB");
  for (const name of readdirSync("migrations").sort()) {
    const statements = readFileSync(`migrations/${name}`, "utf8")
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean);
    await db.batch(statements.map((sql) => db.prepare(sql)));
  }
}, 60_000);

afterAll(() => runtime.dispose());

async function call<T>(
  token: string | null,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: T; header: (name: string) => string | null }> {
  const response = await runtime.dispatchFetch(`${origin}${path}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let parsed: unknown = text;
  try {
    parsed = JSON.parse(text);
  } catch {}
  return {
    status: response.status,
    body: parsed as T,
    header: (name) => response.headers.get(name),
  };
}

async function signIn(otterToken: string): Promise<string> {
  const answer = await call<{ token: string; expiresAt: number }>(
    otterToken,
    "POST",
    "/api/auth/suite-session",
    {},
  );
  expect(answer.status).toBe(200);
  expect(answer.body.expiresAt).toBeLessThanOrEqual(Date.now() + 60 * 60_000);
  return answer.body.token;
}

const api = "/api/v1";

describe("signing in", () => {
  it("takes only what Otter Accounts vouches for", async () => {
    expect((await call("nobody", "POST", "/api/auth/suite-session", {})).status).toBe(401);
    expect((await call("otter-lapsed", "POST", "/api/auth/suite-session", {})).status).toBe(401);
    expect((await call(null, "POST", "/api/auth/suite-session", {})).status).toBe(401);
  });

  it("answers nothing without a session, and never to an Otter token itself", async () => {
    expect((await call(null, "GET", `${api}/workspaces`)).status).toBe(401);
    expect((await call("otter-robin", "GET", `${api}/workspaces`)).status).toBe(401);
  });
});

describe("workspaces", () => {
  it("start someone new with one Personal workspace, however often they ask at once", async () => {
    const robin = await signIn("otter-robin");
    const lists = await Promise.all(
      [1, 2, 3].map(() => call<{ data: Workspace[] }>(robin, "GET", `${api}/workspaces`)),
    );
    for (const list of lists)
      expect(list.body.data).toMatchObject([{ name: "Personal", kind: "personal", role: "owner" }]);
    expect(new Set(lists.map((l) => l.body.data[0]!.id)).size).toBe(1);
  });

  it("keep each workspace's ledger apart, and from everyone who isn't a member", async () => {
    const robin = await signIn("otter-robin");
    const sam = await signIn("otter-sam");
    const [personal] = (await call<{ data: Workspace[] }>(robin, "GET", `${api}/workspaces`)).body
      .data;
    const holding = (
      await call<{ data: Workspace }>(robin, "POST", `${api}/workspaces`, {
        name: "Holding",
        kind: "holding",
      })
    ).body.data;
    expect(holding).toMatchObject({ kind: "holding", currency: "EUR", role: "owner" });

    const account = async (workspace: string, name: string) =>
      (
        await call<{ data: { id: string } }>(
          robin,
          "POST",
          `${api}/workspaces/${workspace}/accounts`,
          {
            name,
            kind: "bank",
            currency: "EUR",
          },
        )
      ).body.data.id;
    const personalAccount = await account(personal!.id, "N26");
    await account(holding.id, "KBC");

    const imported = await call<{ data: Import; batch: string }>(
      robin,
      "POST",
      `${api}/workspaces/${personal!.id}/imports`,
      {
        accountId: personalAccount,
        name: "january.csv",
        format: "csv",
        key: "import-january",
        lines: [
          { bookedOn: "2026-01-05", amountMinor: -6210, description: "DELHAIZE" },
          { bookedOn: "2026-01-28", amountMinor: 320000, description: "Salary" },
        ],
      },
    );
    expect(imported.status).toBe(201);
    expect(imported.body.data).toMatchObject({ added: 2, actor: { name: "Robin" } });

    const overview = async (workspace: string) =>
      (await call<{ data: Overview }>(robin, "GET", `${api}/workspaces/${workspace}/overview`)).body
        .data;
    expect((await overview(personal!.id)).balances).toEqual([
      { currency: "EUR", balanceMinor: 313790 },
    ]);
    expect((await overview(holding.id)).accounts.map((a) => a.name)).toEqual(["KBC"]);
    expect((await overview(holding.id)).balances).toEqual([{ currency: "EUR", balanceMinor: 0 }]);

    // Sam has a workspace of their own, and Robin's read as not there.
    expect((await call(sam, "GET", `${api}/workspaces/${personal!.id}/overview`)).status).toBe(404);
    expect((await call(sam, "DELETE", `${api}/workspaces/${personal!.id}`)).status).toBe(404);

    const entries = await call<{ data: Entry[] }>(
      robin,
      "GET",
      `${api}/workspaces/${personal!.id}/entries?q=delhaize`,
    );
    expect(entries.body.data.map((e) => e.amountMinor)).toEqual([-6210]);

    const undone = await call(robin, "POST", `${api}/workspaces/${personal!.id}/undo`, {
      batch: imported.body.batch,
    });
    expect(undone.status).toBe(200);
    expect((await overview(personal!.id)).balances[0]!.balanceMinor).toBe(0);
  });

  it("export as a file, rename, and delete with their ledger", async () => {
    const robin = await signIn("otter-robin");
    const made = (
      await call<{ data: Workspace }>(robin, "POST", `${api}/workspaces`, {
        name: "Side project",
        kind: "personal",
      })
    ).body.data;
    const at = `${api}/workspaces/${made.id}`;
    await call(robin, "POST", `${at}/accounts`, { name: "Cash", kind: "cash", currency: "EUR" });

    expect(
      (await call<{ data: Workspace }>(robin, "PATCH", at, { name: "Flat" })).body.data.name,
    ).toBe("Flat");
    const file = await call<string>(robin, "GET", `${at}/export?format=csv`);
    expect(file.header("content-disposition")).toBe('attachment; filename="flat.csv"');
    expect(file.body.startsWith("Date,Account,")).toBe(true);

    expect((await call(robin, "DELETE", at)).status).toBe(200);
    expect((await call(robin, "GET", `${at}/overview`)).status).toBe(404);
    const left = (await call<{ data: Workspace[] }>(robin, "GET", `${api}/workspaces`)).body.data;
    expect(left.some((w) => w.id === made.id)).toBe(false);
  });

  it("say what was wrong with a request", async () => {
    const robin = await signIn("otter-robin");
    const bad = await call<{ error: { code: string } }>(robin, "POST", `${api}/workspaces`, {
      name: "",
      kind: "holding",
    });
    expect(bad).toMatchObject({ status: 400, body: { error: { code: "invalid" } } });
    expect((await call(robin, "GET", `${api}/nope`)).status).toBe(404);
  });
});

describe("the web app", () => {
  it("is answered across origins, and only it", async () => {
    const robin = await signIn("otter-robin");
    const from = (o: string) => call(robin, "GET", `${api}/workspaces`, undefined, { origin: o });
    expect((await from("https://otter.otterware.app")).header("access-control-allow-origin")).toBe(
      "https://otter.otterware.app",
    );
    expect((await from("https://evil.example")).header("access-control-allow-origin")).toBeNull();
    const preflight = await call(null, "OPTIONS", `${api}/workspaces`, undefined, {
      origin: "https://otter.otterware.app",
      "access-control-request-method": "GET",
    });
    expect(preflight.status).toBe(204);
  });
});
