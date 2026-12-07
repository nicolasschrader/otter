/**
 * Otter Accounting's API (https://accounting.otterware.app). It has no pages and no sign-in of
 * its own: the apps reach it as their Otter account, with a session the relay asks for
 * (`/api/auth/suite-session`, as Otter Drive's). A request for a workspace is checked against
 * the directory here, then answered by that workspace's own Durable Object.
 */

import {
  API_VERSION,
  createWorkspaceSchema,
  updateWorkspaceSchema,
  type Actor,
  type ApiError,
  type Workspace,
} from "@otter/contracts/accounting";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { ZodError } from "zod";

import * as directory from "./directory.ts";
import { CONTEXT_HEADER, WorkspaceLedger, type LedgerContext } from "./workspace.ts";

export { WorkspaceLedger };

export interface Env {
  DB: D1Database;
  WORKSPACE: DurableObjectNamespace<WorkspaceLedger>;
  /** Otter Accounts' auth API: the only one that says whose an Otter session is. */
  OTTER_AUTH_URL: string;
}

type App = { Bindings: Env; Variables: { actor: Actor; workspace: Workspace } };

/** Otter's web app calls from its own origin with a Bearer token, never a cookie. */
const APP_ORIGINS = new Set(["https://otter.otterware.app", "http://localhost:5833"]);

const error = (status: number, code: string, message: string) =>
  new HTTPException(status as 400, { message, cause: code });

const app = new Hono<App>();

app.use("*", async (c, next) => {
  const origin = c.req.header("origin");
  const allowed = origin && APP_ORIGINS.has(origin) ? origin : null;
  if (c.req.method === "OPTIONS")
    return new Response(null, {
      status: allowed ? 204 : 403,
      headers: allowed
        ? {
            "access-control-allow-origin": allowed,
            "access-control-allow-methods": "GET, POST, PATCH, DELETE",
            "access-control-allow-headers": "authorization, content-type",
            "access-control-max-age": "600",
            vary: "origin",
          }
        : {},
    });
  await next();
  if (allowed) {
    // A Durable Object's answer is immutable: copy it to add to its headers.
    c.res = new Response(c.res.body, c.res);
    c.res.headers.set("access-control-allow-origin", allowed);
    c.res.headers.set("access-control-expose-headers", "content-disposition");
    c.res.headers.append("vary", "origin");
  }
});

app.onError((err, c) => {
  const answer = (status: number, code: string, message: string) =>
    c.json({ error: { code, message } } satisfies ApiError, status as 400);
  if (err instanceof HTTPException)
    return answer(err.status, typeof err.cause === "string" ? err.cause : "error", err.message);
  if (err instanceof ZodError) {
    const issue = err.issues[0];
    return answer(
      400,
      "invalid",
      issue ? `${issue.path.join(".") || "The request"}: ${issue.message}` : "Invalid request.",
    );
  }
  console.error(err);
  return answer(500, "internal", "Otter Accounting couldn't do that. Try again.");
});

app.get("/", (c) => c.text("Otter Accounting"));

/**
 * An Accounting session for an Otter session. Only Otter Accounts says whose the token is; the
 * session made here ends with it, and within the hour either way.
 */
app.post("/api/auth/suite-session", async (c) => {
  const authorization = c.req.header("authorization");
  if (!authorization?.startsWith("Bearer ")) throw error(401, "unauthorized", "Not signed in.");
  const response = await fetch(`${c.env.OTTER_AUTH_URL}/get-session`, {
    headers: { authorization },
    redirect: "manual",
    signal: AbortSignal.timeout(10_000),
  }).catch(() => {
    throw error(502, "unavailable", "Otter Accounts is unavailable. Try again.");
  });
  if (!response.ok) throw error(401, "unauthorized", "Not signed in.");
  const identity = (await response.json()) as {
    user?: { id?: string; email?: string; emailVerified?: boolean; name?: string };
    session?: { expiresAt?: string };
  } | null;
  const until = new Date(identity?.session?.expiresAt ?? "").getTime();
  const user = identity?.user;
  if (!user?.id || !user.email || !user.emailVerified || !(until > Date.now()))
    throw error(401, "unauthorized", "Not signed in.");
  return c.json(
    await directory.startSession(
      c.env.DB,
      { id: user.id, email: user.email, name: user.name || user.email },
      until,
    ),
  );
});

const api = new Hono<App>();

api.use("*", async (c, next) => {
  const authorization = c.req.header("authorization");
  const actor = authorization?.startsWith("Bearer ")
    ? await directory.sessionActor(c.env.DB, authorization.slice(7))
    : null;
  if (!actor) throw error(401, "unauthorized", "Not signed in.");
  c.set("actor", actor);
  await next();
});

api.get("/workspaces", async (c) =>
  c.json({ data: await directory.workspaces(c.env.DB, c.var.actor.id) }),
);

api.post("/workspaces", async (c) => {
  const input = createWorkspaceSchema.parse(await c.req.json().catch(() => null));
  const made = await directory.createWorkspace(c.env.DB, c.var.actor.id, input);
  if (!made)
    throw error(409, "limit", `You can have ${directory.MAX_WORKSPACES} workspaces of your own.`);
  return c.json({ data: made }, 201);
});

for (const path of ["/workspaces/:id", "/workspaces/:id/*"])
  api.use(path, async (c, next) => {
    const found = await directory.workspace(c.env.DB, c.var.actor.id, c.req.param("id") ?? "");
    // Not a member reads the same as not there: a workspace's id says nothing to anyone else.
    if (!found) throw error(404, "not_found", "That workspace isn't there.");
    c.set("workspace", found);
    await next();
  });

const ledgerOf = (env: Env, id: string) => env.WORKSPACE.get(env.WORKSPACE.idFromName(id));

const ownerOnly = (workspace: Workspace) => {
  if (workspace.role !== "owner")
    throw error(403, "forbidden", "Only the workspace's owner can do that.");
};

api.patch("/workspaces/:id", async (c) => {
  ownerOnly(c.var.workspace);
  const { name } = updateWorkspaceSchema.parse(await c.req.json().catch(() => null));
  await directory.renameWorkspace(c.env.DB, c.var.workspace.id, name);
  return c.json({ data: { ...c.var.workspace, name } });
});

api.delete("/workspaces/:id", async (c) => {
  ownerOnly(c.var.workspace);
  // The ledger first: a directory row with no ledger can be deleted again, a ledger with no row can't be found.
  await ledgerOf(c.env, c.var.workspace.id).destroy();
  await directory.deleteWorkspace(c.env.DB, c.var.workspace.id);
  return c.json({ data: null });
});

api.all("/workspaces/:id/*", (c) => {
  const { id, name, kind, currency, role } = c.var.workspace;
  const path = new URL(c.req.url).pathname
    .slice(`/api/${API_VERSION}/workspaces/${id}/`.length)
    .split("/")
    .filter(Boolean)
    .map(decodeURIComponent);
  const context: LedgerContext = {
    actor: c.var.actor,
    role,
    workspace: { name, kind, currency },
    path,
  };
  const request = new Request(c.req.raw, c.req.raw);
  request.headers.set(CONTEXT_HEADER, encodeURIComponent(JSON.stringify(context)));
  request.headers.delete("authorization");
  return ledgerOf(c.env, id).fetch(request);
});

app.route(`/api/${API_VERSION}`, api);
app.notFound((c) =>
  c.json({ error: { code: "not_found", message: "No such route." } } satisfies ApiError, 404),
);

export default app;
