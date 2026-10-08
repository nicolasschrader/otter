import { createServer, type Server } from "node:http";
import { readFileSync, readdirSync } from "node:fs";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { exportJWK, generateKeyPair, SignJWT, createLocalJWKSet, jwtVerify } from "jose";
import { beforeAll, afterAll, it, expect } from "vite-plus/test";

const accounts = "https://accounts.otterware.app";
const mail = "https://relay.mail.otterware.app";
const app = "https://mail.otterware.app";
const secret = "test-secret-that-is-long-enough-for-better-auth";
let runtime: Miniflare;
let google: Server;
let privateKey: CryptoKey;
let sequence = 0;
const lifecycle: string[] = [];
const googleCodes = new Map<string, string>();

beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  privateKey = pair.privateKey;
  const jwk = { ...(await exportJWK(pair.publicKey)), kid: "google", alg: "RS256" };
  google = createServer((_req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ keys: [jwk] }));
  });
  await new Promise<void>((resolve) => google.listen(0, "127.0.0.1", resolve));
  const googlePort = (google.address() as { port: number }).port;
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
      workers: [
        {
          name: "test",
          modules: true,
          compatibilityDate: "2026-09-01",
          serviceBindings: { ACCOUNTS: "accounts", MAIL: "mail" },
          script: `export default { fetch(request, env) {
            const headers = new Headers(request.headers);
            const origin = headers.get('x-test-origin');
            if (origin) headers.set('origin', origin);
            headers.delete('x-test-origin');
            if (headers.has('x-test-mode')) headers.set('sec-fetch-mode', headers.get('x-test-mode'));
            headers.delete('x-test-mode');
            const target = headers.get('x-test-legacy') ? env.MAIL : env.ACCOUNTS;
            headers.delete('x-test-legacy');
            return target.fetch(new Request(request, { headers }));
          } };`,
        },
        {
          name: "accounts",
          modules: true,
          script: bundle.outputFiles[0]!.text,
          compatibilityDate: "2026-09-01",
          compatibilityFlags: ["nodejs_compat"],
          d1Databases: { DB: "identity" },
          serviceBindings: { MAIL: { name: "mail", entrypoint: "Lifecycle" } },
          outboundService: async (request) => {
            if (request.url === "https://www.googleapis.com/oauth2/v3/certs")
              return Response.json({ keys: [jwk] });
            if (request.url === "https://oauth2.googleapis.com/token") {
              const body = new URLSearchParams(await request.text());
              const token = googleCodes.get(body.get("code") ?? "");
              expect(body.get("client_id")).toBe("new-google-web");
              expect(body.get("client_secret")).toBe("new-test-secret");
              expect(body.get("redirect_uri")).toBe(`${mail}/v1/auth/callback/google`);
              expect(body.get("code_verifier")).toBeTruthy();
              return token
                ? Response.json({
                    access_token: "fake-google-access",
                    token_type: "Bearer",
                    expires_in: 3600,
                    id_token: token,
                  })
                : Response.json({ error: "invalid_grant" }, { status: 400 });
            }
            if (new URL(request.url).origin === "https://relay.code.otterware.app") {
              lifecycle.push(JSON.stringify({ code: request.headers.get("authorization") }));
              return new Response(null, { status: 204 });
            }
            if (new URL(request.url).origin === "https://drive.otterware.app") {
              lifecycle.push(JSON.stringify({ drive: await request.text() }));
              return new Response(null, { status: 204 });
            }
            return fetch(request.url, {
              method: request.method,
              headers: Object.fromEntries(request.headers),
              body: request.body ? await request.arrayBuffer() : undefined,
            });
          },
          bindings: {
            BETTER_AUTH_URL: accounts,
            MAIL_AUTH_URL: mail,
            APP_ORIGIN: app,
            DRIVE_ORIGIN: "https://drive.otterware.app",
            SITE_ORIGIN: "https://otterware.app",
            COOKIE_DOMAIN: "mail.otterware.app",
            BETTER_AUTH_SECRET: secret,
            GOOGLE_CLIENT_ID: "google-test",
            GOOGLE_WEB_CLIENT_ID: "google-test",
            GOOGLE_WEB_CLIENT_SECRET: "test",
            GOOGLE_AUTH_CLIENT_ID: "new-google-web",
            GOOGLE_AUTH_CLIENT_SECRET: "new-test-secret",
            GOOGLE_LEGACY_CLIENT_IDS: "legacy-google-native",
            GOOGLE_CALENDAR_CLIENT_ID: "calendar-google",
            GOOGLE_OTTERWARE_CLIENT_ID: "suite-google",
            GOOGLE_JWKS_URL: `http://127.0.0.1:${googlePort}/jwks`,
          },
        },
        {
          name: "mail",
          modules: true,
          compatibilityDate: "2026-09-01",
          serviceBindings: {
            ACCOUNTS: { name: "accounts", entrypoint: "MailIdentity" },
            RECORD: async (req) => {
              lifecycle.push(await req.text());
              return new Response(null);
            },
          },
          script: `
      import { WorkerEntrypoint } from 'cloudflare:workers';
      export class Lifecycle extends WorkerEntrypoint {
        async disconnect(user, session) { await this.env.RECORD.fetch('http://record/', { method: 'POST', body: JSON.stringify({ user, session }) }); }
        async deleteUser(user) { await this.disconnect(user); }
      }
      export default { async fetch(request, env) {
        if (new URL(request.url).pathname === '/session') return Response.json(await env.ACCOUNTS.getSession(Object.fromEntries(request.headers)));
        return env.ACCOUNTS.fetch(request);
      } };
    `,
        },
      ],
    }),
  );
  const db = await runtime.getD1Database("DB", "accounts");
  for (const name of readdirSync("migrations").sort()) {
    const statements = readFileSync(`migrations/${name}`, "utf8")
      .replace(/^\s*--.*$/gm, "")
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean);
    await db.batch(statements.map((sql) => db.prepare(sql)));
  }
}, 60_000);

afterAll(async () => {
  await runtime?.dispose();
  google?.close();
});

async function request(path: string, init?: RequestInit, legacy = false) {
  const worker = await runtime.getWorker("test");
  const headers = new Headers(init?.headers);
  if (headers.has("origin")) {
    headers.set("x-test-origin", headers.get("origin")!);
    headers.delete("origin");
  }
  if (headers.has("sec-fetch-mode")) headers.set("x-test-mode", headers.get("sec-fetch-mode")!);
  if (legacy) headers.set("x-test-legacy", "1");
  return worker.fetch(`${legacy ? mail : accounts}${path}`, {
    redirect: "manual",
    ...init,
    headers: Object.fromEntries(headers),
  } as Parameters<typeof worker.fetch>[1]);
}
function json(body: unknown, headers: Record<string, string> = {}): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  };
}
type TestResponse = Awaited<ReturnType<typeof request>>;
function cookies(response: TestResponse) {
  return response.headers
    .getSetCookie()
    .map((v) => v.split(";")[0])
    .join("; ");
}
async function signIn(
  legacy = false,
  email = `test-${++sequence}@otter.example`,
  audience = "google-test",
) {
  const token = await new SignJWT({ email, email_verified: true, name: "Example" })
    .setProtectedHeader({ alg: "RS256", kid: "google" })
    .setIssuer("https://accounts.google.com")
    .setAudience(audience)
    .setSubject(email)
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(privateKey);
  const response = await request(
    "/v1/auth/sign-in/social",
    json({ provider: "google", idToken: { token } }),
    legacy,
  );
  expect(response.status, await response.clone().text()).toBe(200);
  return {
    response,
    cookie: cookies(response),
    ...((await response.json()) as { token: string; user: { id: string; email: string } }),
  };
}
async function redirect(response: TestResponse) {
  if (response.status === 200) return ((await response.json()) as { url: string }).url;
  expect(response.status, await response.clone().text()).toBe(302);
  return response.headers.get("location")!;
}

it("preserves the account and existing sessions across Google OAuth projects", async () => {
  const original = await signIn(true, "project-migration@otter.example", "legacy-google-native");
  const current = await signIn(false, original.user.email, "new-google-web");
  expect(current.user.id).toBe(original.user.id);
  const calendar = await signIn(false, original.user.email, "calendar-google");
  expect(calendar.user.id).toBe(original.user.id);
  const session = await request(
    "/session",
    { headers: { authorization: `Bearer ${original.token}` } },
    true,
  );
  expect(await session.json()).toMatchObject({ user: { id: original.user.id } });
});

it("publishes the neutral issuer with isolated cookies and no public RPC routes", async () => {
  const config = await (await request("/v1/auth/.well-known/openid-configuration")).json();
  expect(config).toMatchObject({
    issuer: `${accounts}/v1/auth`,
    code_challenge_methods_supported: ["S256"],
  });
  const user = await signIn();
  expect(user.response.headers.get("set-cookie")).not.toContain("Domain=");
  expect(user.cookie).toContain("__Host-otter-accounts.session_token=");
  expect((await request("/mail/start", json({}))).status).toBe(404);
});

it("keeps native Mail credentials, cookie names, and user IDs compatible", async () => {
  const native = await signIn(true, "existing@otter.example");
  expect(native.response.headers.get("set-cookie")).toContain("Domain=mail.otterware.app");
  const session = await request(
    "/session",
    { headers: { authorization: `Bearer ${native.token}` } },
    true,
  );
  expect(await session.json()).toMatchObject({ user: { id: native.user.id } });
  const browser = await signIn(false, "existing@otter.example");
  expect(browser.user.id).toBe(native.user.id);
  expect(
    await (await request("/session", { headers: { cookie: native.cookie } }, true)).json(),
  ).toMatchObject({ user: { id: native.user.id } });
});

it("uses central OIDC for Mail browser sign-in and validates state before issuing a Mail cookie", async () => {
  const signed = await signIn();
  const started = await request(
    "/v1/auth/sign-in/social",
    json({ provider: "google", callbackURL: `${app}/app` }, { origin: app }),
    true,
  );
  expect(started.status, await started.clone().text()).toBe(200);
  const stateCookies = cookies(started);
  const url = new URL(((await started.json()) as { url: string }).url);
  expect(url.origin).toBe(accounts);
  expect(url.searchParams.get("code_challenge_method")).toBe("S256");
  const authorized = await request(`${url.pathname}${url.search}`, {
    headers: { cookie: signed.cookie, accept: "text/html" },
  });
  const callback = new URL(await redirect(authorized));
  const rejected = await request(`${callback.pathname}${callback.search}`, undefined, true);
  expect(rejected.status).toBe(400);
  const completed = await request(
    `${callback.pathname}${callback.search}`,
    { headers: { cookie: stateCookies } },
    true,
  );
  expect(completed.status, await completed.clone().text()).toBe(302);
  expect(completed.headers.get("location")).toBe(`${app}/app`);
  expect(completed.headers.get("set-cookie")).toContain("Domain=mail.otterware.app");
  const mailSession = await request("/session", { headers: { cookie: cookies(completed) } }, true);
  expect(await mailSession.json()).toMatchObject({ user: { id: signed.user.id } });
  expect(
    (
      await request(
        `${callback.pathname}${callback.search}`,
        { headers: { cookie: stateCookies } },
        true,
      )
    ).status,
  ).toBe(400);
});

it("keeps Google's registered callback while returning new flows to their state cookie", async () => {
  const started = await request(
    "/v1/auth/sign-in/social",
    json(
      { provider: "google", callbackURL: `${accounts}/otter/account`, disableRedirect: true },
      { origin: accounts },
    ),
  );
  const url = new URL(((await started.json()) as { url: string }).url);
  expect(url.searchParams.get("redirect_uri")).toBe(`${mail}/v1/auth/callback/google`);
  const route = `/v1/auth/callback/google?state=${url.searchParams.get("state")}&error=access_denied`;
  const returned = await request(route, undefined, true);
  expect(returned.headers.get("location")).toBe(`${accounts}${route}`);
  const failed = await request(route, { headers: { cookie: cookies(started) } });
  expect(failed.headers.get("location")).toContain("error=access_denied");
});

it("issues Drive tokens under the central issuer and rejects invalid redirects and PKCE", async () => {
  const signed = await signIn();
  const verifier = "x".repeat(64);
  const challenge = Buffer.from(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)),
  ).toString("base64url");
  const query = new URLSearchParams({
    client_id: "otter-drive",
    redirect_uri: "https://drive.otterware.app/api/auth/callback/otter",
    response_type: "code",
    scope: "openid profile email",
    state: "state",
    nonce: "nonce",
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  const authorization = await request(`/v1/auth/oauth2/authorize?${query}`, {
    headers: { cookie: signed.cookie },
  });
  const callback = new URL(await redirect(authorization));
  const response = await request("/v1/auth/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: "otter-drive",
      redirect_uri: query.get("redirect_uri")!,
      grant_type: "authorization_code",
      code: callback.searchParams.get("code")!,
      code_verifier: verifier,
    }),
  });
  expect(response.status, await response.clone().text()).toBe(200);
  const { id_token } = (await response.json()) as { id_token: string };
  const keys = (await (await request("/v1/auth/jwks")).json()) as Parameters<
    typeof createLocalJWKSet
  >[0];
  expect(
    (
      await jwtVerify(id_token, createLocalJWKSet(keys), {
        issuer: `${accounts}/v1/auth`,
        audience: "otter-drive",
      })
    ).payload,
  ).toMatchObject({ sub: signed.user.id, nonce: "nonce" });
  const oldDelete = await request(
    "/v1/auth/delete-user",
    json({}, { authorization: `Bearer ${signed.token}` }),
    true,
  );
  expect(oldDelete.status).toBe(403);
  query.set("redirect_uri", "https://usercontent.otterware.app/callback");
  expect(
    await redirect(
      await request(`/v1/auth/oauth2/authorize?${query}`, { headers: { cookie: signed.cookie } }),
    ),
  ).not.toContain("https://usercontent.otterware.app");
  // Exercise the actual Worker fetch implementation, not a Node-only mock.
  // Cloudflare rejects redirect: "error" before dispatching the notification.
  const before = lifecycle.length;
  expect(
    (await request("/v1/auth/sign-out", json({}, { cookie: signed.cookie, origin: accounts })))
      .status,
  ).toBe(200);
  const notification = lifecycle
    .slice(before)
    .map((value) => JSON.parse(value) as { drive?: string })
    .find((value) => value.drive);
  expect(notification).toBeDefined();
  const logoutToken = new URLSearchParams(notification!.drive).get("logout_token")!;
  const { payload } = await jwtVerify(logoutToken, createLocalJWKSet(keys), {
    issuer: `${accounts}/v1/auth`,
    audience: "otter-drive",
  });
  expect(payload.sub).toBe(signed.user.id);
  expect(payload.sid).toBeTypeOf("string");
  expect(payload.events).toEqual({ "http://schemas.openid.net/event/backchannel-logout": {} });
});

it("rejects untrusted Mail callbacks and content-origin sign-in", async () => {
  expect(
    (
      await request(
        "/v1/auth/sign-in/social",
        json({ provider: "google", callbackURL: "https://evil.example" }, { origin: app }),
        true,
      )
    ).status,
  ).toBe(400);
  expect(
    (
      await request(
        "/v1/auth/sign-in/social",
        json({ provider: "google" }, { origin: "https://usercontent.otterware.app" }),
        true,
      )
    ).status,
  ).toBe(403);
});

it("revokes existing Mail sessions and notifies Mail's private lifecycle endpoint", async () => {
  const signed = await signIn(true);
  const response = await request(
    "/v1/auth/sign-out",
    json({}, { authorization: `Bearer ${signed.token}` }),
    true,
  );
  expect(response.status).toBe(200);
  expect(
    await (
      await request("/session", { headers: { authorization: `Bearer ${signed.token}` } }, true)
    ).json(),
  ).toBeNull();
  expect(lifecycle.some((event) => JSON.parse(event).user === signed.user.id)).toBe(true);
});

it("requires same-origin confirmation and deletes the identity and Mail sessions together", async () => {
  const signed = await signIn();
  const native = await signIn(true, signed.user.email);
  expect(
    (
      await request(
        "/otter/delete-account",
        json({ confirmation: "DELETE" }, { cookie: signed.cookie }),
      )
    ).status,
  ).toBe(403);
  expect(
    (
      await request(
        "/otter/delete-account",
        json({ confirmation: "wrong" }, { cookie: signed.cookie, origin: accounts }),
      )
    ).status,
  ).toBe(400);
  const deleted = await request(
    "/otter/delete-account",
    json({ confirmation: "DELETE" }, { cookie: signed.cookie, origin: accounts }),
  );
  expect(deleted.status, await deleted.clone().text()).toBe(200);
  expect(
    await (
      await request("/session", { headers: { authorization: `Bearer ${native.token}` } }, true)
    ).json(),
  ).toBeNull();
  const db = await runtime.getD1Database("DB", "accounts");
  expect(
    await db.prepare("SELECT id FROM user WHERE id=?").bind(signed.user.id).first(),
  ).toBeNull();
  expect(lifecycle.some((event) => JSON.parse(event).user === signed.user.id)).toBe(true);
});

function form(app: string, origin: string, cookie = "", authorization?: string): RequestInit {
  return {
    method: "POST",
    headers: {
      origin,
      cookie,
      ...(authorization ? { authorization } : {}),
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ app }),
  };
}

it("only tells trusted app origins whether the browser has an Accounts session", async () => {
  const signed = await signIn();
  for (const origin of [app, "https://drive.otterware.app", "https://otterware.app"]) {
    const response = await request("/otter/session", {
      headers: { origin, cookie: signed.cookie },
    });
    expect(await response.json()).toEqual({ signedIn: true });
    expect(response.headers.get("access-control-allow-origin")).toBe(origin);
    expect(response.headers.get("access-control-allow-credentials")).toBe("true");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await (await request("/otter/session", { headers: { origin } })).json()).toEqual({
      signedIn: false,
    });
  }
  for (const origin of ["https://usercontent.otterware.app", "https://evil.example", ""]) {
    const response = await request("/otter/session", {
      headers: { origin, cookie: signed.cookie },
    });
    expect(response.status).toBe(403);
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
  }
});

it("ends current Accounts and legacy Mail browser sessions while preserving other devices", async () => {
  const signed = await signIn();
  const legacy = await signIn(true, signed.user.email);
  const native = await signIn(true, signed.user.email);
  const start = await request(
    "/v1/auth/browser-sign-out/start",
    form("mail", app, legacy.cookie),
    true,
  );
  expect(start.status).toBe(200);
  expect(start.headers.get("referrer-policy")).toBe("strict-origin");
  expect(await start.text()).toContain(`action="${accounts}/otter/sign-out"`);
  const central = await request(
    "/otter/sign-out",
    form("mail", mail, signed.cookie, `Bearer ${native.token}`),
  );
  expect(central.status).toBe(200);
  expect(central.headers.get("referrer-policy")).toBe("strict-origin");
  expect(central.headers.get("set-cookie")).toContain("Max-Age=0");
  expect(await central.text()).toContain(`action="${mail}/v1/auth/browser-sign-out"`);
  expect(
    await (
      await request("/otter/session", { headers: { origin: app, cookie: signed.cookie } })
    ).json(),
  ).toEqual({ signedIn: false });
  const finish = await request(
    "/v1/auth/browser-sign-out",
    form("mail", accounts, legacy.cookie),
    true,
  );
  expect(finish.status).toBe(200);
  expect(finish.headers.get("referrer-policy")).toBe("strict-origin");
  expect(finish.headers.get("content-security-policy")).toContain(
    `form-action https://drive.otterware.app ${app};`,
  );
  expect(await finish.text()).toContain(
    'action="https://drive.otterware.app/api/auth/browser-sign-out"',
  );
  expect(
    await (await request("/session", { headers: { cookie: legacy.cookie } }, true)).json(),
  ).toBeNull();
  expect(
    await (
      await request("/session", { headers: { authorization: `Bearer ${native.token}` } }, true)
    ).json(),
  ).toMatchObject({ user: { id: signed.user.id } });
  // Idempotent hops also clear cookies when the user was not signed into an app.
  expect(
    (await request("/otter/sign-out", form("drive", "https://drive.otterware.app"))).status,
  ).toBe(200);
  expect((await request("/v1/auth/browser-sign-out", form("drive", accounts), true)).status).toBe(
    200,
  );
});

it("rejects forged browser logout, unknown destinations and GET without ending sessions", async () => {
  const signed = await signIn();
  for (const origin of ["https://usercontent.otterware.app", "https://evil.example", ""]) {
    expect((await request("/otter/sign-out", form("drive", origin, signed.cookie))).status).toBe(
      403,
    );
    expect(
      (await request("/v1/auth/browser-sign-out/start", form("mail", origin), true)).status,
    ).toBe(403);
    expect((await request("/v1/auth/browser-sign-out", form("mail", origin), true)).status).toBe(
      403,
    );
  }
  expect(
    (await request("/otter/sign-out", form("https://evil.example", app, signed.cookie))).status,
  ).toBe(400);
  expect((await request("/otter/sign-out", { headers: { cookie: signed.cookie } })).status).toBe(
    404,
  );
  expect(
    await (
      await request("/otter/session", { headers: { origin: app, cookie: signed.cookie } })
    ).json(),
  ).toEqual({ signedIn: true });
});

it("returns a new Google browser sign-in to the original Mail deep link", async () => {
  const destination = `${app}/all/inbox?from=login#message`;
  const started = await request(
    "/v1/auth/sign-in/social",
    json({ provider: "google", callbackURL: destination }, { origin: app }),
    true,
  );
  const authorize = new URL(((await started.json()) as { url: string }).url);
  const login = new URL(
    await redirect(
      await request(authorize.pathname + authorize.search, { headers: { accept: "text/html" } }),
    ),
  );
  expect(login.pathname).toBe("/otter/sign-in");
  const beginGoogle = await request(
    "/v1/auth/sign-in/social",
    json(
      {
        provider: "google",
        callbackURL: `${accounts}/otter/account`,
        errorCallbackURL: login.href,
        disableRedirect: true,
        oauth_query: login.search.slice(1),
      },
      { origin: accounts },
    ),
  );
  expect(beginGoogle.status, await beginGoogle.clone().text()).toBe(200);
  const googleUrl = new URL(((await beginGoogle.json()) as { url: string }).url);
  const code = `fake-google-code-${++sequence}`;
  const email = `browser-${sequence}@otter.example`;
  googleCodes.set(
    code,
    await new SignJWT({ email, email_verified: true, name: "Browser Example" })
      .setProtectedHeader({ alg: "RS256", kid: "google" })
      .setIssuer("https://accounts.google.com")
      .setAudience("google-test")
      .setSubject(email)
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(privateKey),
  );
  const googleCallback = `/v1/auth/callback/google?state=${googleUrl.searchParams.get("state")}&code=${code}`;
  const relayCallback = await request(googleCallback, undefined, true);
  expect(relayCallback.headers.get("location")).toBe(accounts + googleCallback);
  const signed = await request(googleCallback, {
    headers: { cookie: cookies(beginGoogle), accept: "text/html", "sec-fetch-mode": "navigate" },
  });
  const mailCallback = new URL(await redirect(signed));
  expect(mailCallback.origin, mailCallback.href).toBe(mail);
  expect(mailCallback.searchParams.has("code")).toBe(true);
  const completed = await request(
    mailCallback.pathname + mailCallback.search,
    { headers: { cookie: cookies(started) } },
    true,
  );
  expect(completed.headers.get("location")).toBe(destination);
  const identity = await (
    await request("/session", { headers: { cookie: cookies(completed) } }, true)
  ).json();
  expect(identity).toMatchObject({ user: { email } });
  const status = await request("/otter/session", {
    headers: { origin: app, cookie: cookies(signed) },
  });
  expect(await status.json()).toEqual({ signedIn: true });
  const welcome = await request("/otter/sign-in", { headers: { cookie: cookies(signed) } });
  expect(welcome.headers.get("location")).toBe("/otter/account");
});

it("returns Google cancellation to the branded page with a retryable app request", async () => {
  const started = await request(
    "/v1/auth/sign-in/social",
    json({ provider: "google", callbackURL: `${app}/app` }, { origin: app }),
    true,
  );
  const authorize = new URL(((await started.json()) as { url: string }).url);
  const login = new URL(
    await redirect(
      await request(authorize.pathname + authorize.search, { headers: { accept: "text/html" } }),
    ),
  );
  const body = {
    provider: "google",
    callbackURL: `${accounts}/otter/account`,
    errorCallbackURL: login.href,
    disableRedirect: true,
    oauth_query: login.search.slice(1),
  };
  const begun = await request("/v1/auth/sign-in/social", json(body, { origin: accounts }));
  const googleUrl = new URL(((await begun.json()) as { url: string }).url);
  const cancelled = await request(
    `/v1/auth/callback/google?state=${googleUrl.searchParams.get("state")}&error=access_denied`,
    { headers: { cookie: cookies(begun) } },
  );
  const retry = new URL(cancelled.headers.get("location")!);
  expect(retry.origin).toBe(accounts);
  expect(retry.pathname).toBe("/otter/sign-in");
  expect(retry.searchParams.get("client_id")).toBe("otter-mail");
  const page = await request(retry.pathname + retry.search);
  expect(await page.text()).toContain("Sign-in was cancelled.");
  const second = await request("/v1/auth/sign-in/social", json(body, { origin: accounts }));
  expect(second.status, await second.clone().text()).toBe(200);
});

async function codeTokens(
  client = "otter-code-web",
  redirectUri = "https://code.otterware.app/account/callback",
  origin = "https://code.otterware.app",
) {
  const signed = await signIn();
  const verifier = "c".repeat(64);
  const challenge = Buffer.from(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)),
  ).toString("base64url");
  const resource = "https://relay.code.otterware.app";
  const query = new URLSearchParams({
    client_id: client,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: "openid profile email offline_access",
    resource,
    state: "code-state",
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  const authorization = await request(`/v1/auth/oauth2/authorize?${query}`, {
    headers: { cookie: signed.cookie },
  });
  const callback = new URL(await redirect(authorization));
  expect(callback.searchParams.get("state")).toBe("code-state");
  expect(callback.searchParams.get("code"), callback.href).toBeTruthy();
  const response = await request("/v1/auth/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", origin },
    body: new URLSearchParams({
      client_id: client,
      redirect_uri: redirectUri,
      resource,
      grant_type: "authorization_code",
      code: callback.searchParams.get("code")!,
      code_verifier: verifier,
    }),
  });
  expect(response.status, await response.clone().text()).toBe(200);
  expect(response.headers.get("access-control-allow-origin")).toBe("*");
  expect(response.headers.has("access-control-allow-credentials")).toBe(false);
  return {
    signed,
    ...((await response.json()) as { access_token: string; refresh_token: string }),
  };
}

it("signs Code in with the canonical identity, rotates refresh credentials and checks revocation", async () => {
  const tokens = await codeTokens();
  const session = await request("/v1/auth/code/session", {
    headers: { authorization: `Bearer ${tokens.access_token}` },
  });
  expect(session.status, await session.clone().text()).toBe(200);
  expect(await session.json()).toMatchObject({
    id: tokens.signed.user.id,
    email: tokens.signed.user.email,
  });
  const rotated = await request("/v1/auth/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: "otter-code-web",
      grant_type: "refresh_token",
      refresh_token: tokens.refresh_token,
      resource: "https://relay.code.otterware.app",
    }),
  });
  expect(rotated.status, await rotated.clone().text()).toBe(200);
  expect(await rotated.json()).toMatchObject({
    token_type: "Bearer",
    refresh_token: expect.any(String),
  });
  await request("/v1/auth/sign-out", json({}, { cookie: tokens.signed.cookie, origin: accounts }));
  expect(
    (
      await request("/v1/auth/code/session", {
        headers: { authorization: `Bearer ${tokens.access_token}` },
      })
    ).status,
  ).toBe(401);
});

it("accepts exact native Code callbacks and rejects a Mail session as a Code API token", async () => {
  for (const uri of [
    "ottercode://account/callback",
    "ottercode-dev://account/callback",
    "ottercode-preview://account/callback",
  ]) {
    const tokens = await codeTokens("otter-code-mobile", uri);
    expect(
      (
        await request("/v1/auth/code/session", {
          headers: { authorization: `Bearer ${tokens.access_token}` },
        })
      ).status,
    ).toBe(200);
  }
  const desktop = await codeTokens("otter-code-desktop", "http://127.0.0.1:45678/callback");
  expect(desktop.refresh_token).toBeTruthy();
  const mailSession = await signIn(true);
  expect(
    (
      await request("/v1/auth/code/session", {
        headers: { authorization: `Bearer ${mailSession.token}` },
      })
    ).status,
  ).toBe(401);
});

it("approves a headless Code server and binds its OAuth token to the relay", async () => {
  const signed = await signIn();
  const resource = "https://relay.code.otterware.app";
  const requested = await request("/v1/auth/device/code", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: "otter-code-cli",
      scope: "openid profile email offline_access",
      resource,
    }),
  });
  expect(requested.status, await requested.clone().text()).toBe(200);
  const device = (await requested.json()) as {
    device_code: string;
    user_code: string;
    verification_uri_complete: string;
  };
  expect(device.verification_uri_complete).toContain("/otter/device");
  const review = await request(`/otter/device?user_code=${device.user_code}`, {
    headers: { cookie: signed.cookie },
  });
  expect(review.status, await review.clone().text()).toBe(200);
  expect(await review.text()).toContain(signed.user.email);
  const approval = await request(
    "/v1/auth/device/approve",
    json({ userCode: device.user_code }, { cookie: signed.cookie, origin: accounts }),
  );
  expect(approval.status, await approval.clone().text()).toBe(200);
  const redeemed = await request("/v1/auth/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: "otter-code-cli",
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      device_code: device.device_code,
      resource,
    }),
  });
  expect(redeemed.status, await redeemed.clone().text()).toBe(200);
  const tokens = (await redeemed.json()) as { access_token: string; refresh_token: string };
  expect(tokens.refresh_token).toBeTruthy();
  expect(
    await (
      await request("/v1/auth/code/session", {
        headers: { authorization: `Bearer ${tokens.access_token}` },
      })
    ).json(),
  ).toMatchObject({ id: signed.user.id });
  const deleted = await request(
    "/otter/delete-account",
    json({ confirmation: "DELETE" }, { cookie: signed.cookie, origin: accounts }),
  );
  expect(deleted.status, await deleted.clone().text()).toBe(200);
  expect(lifecycle.some((event) => event.includes('"code":'))).toBe(true);
  expect(
    (
      await request("/v1/auth/code/session", {
        headers: { authorization: `Bearer ${tokens.access_token}` },
      })
    ).status,
  ).toBe(401);
});
it("allows public token and identity requests from local Code browsers without granting cookies", async () => {
  const preflight = await request("/v1/auth/oauth2/token", {
    method: "OPTIONS",
    headers: {
      origin: "http://localhost:5733",
      "access-control-request-method": "POST",
      "access-control-request-headers": "content-type",
    },
  });
  expect(preflight.status).toBe(204);
  expect(preflight.headers.get("access-control-allow-origin")).toBe("*");
  expect(preflight.headers.has("access-control-allow-credentials")).toBe(false);
  const tokens = await codeTokens("otter-code-web", undefined, "http://localhost:5733");
  const revoked = await request("/v1/auth/oauth2/revoke", {
    method: "POST",
    headers: {
      origin: "http://localhost:5733",
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ client_id: "otter-code-web", token: tokens.refresh_token }),
  });
  expect(revoked.status, await revoked.clone().text()).toBe(200);
  expect(revoked.headers.get("access-control-allow-origin")).toBe("*");
  const invalid = await request("/v1/auth/oauth2/token", {
    method: "POST",
    headers: {
      origin: "https://code.otterware.app",
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      client_id: "otter-code-web",
      grant_type: "authorization_code",
      code: "invalid-code",
      code_verifier: "c".repeat(64),
    }),
  });
  expect(invalid.status).toBe(400);
  expect(invalid.headers.get("access-control-allow-origin")).toBe("*");
});

it("revokes Code OAuth access when the native client signs out of its grant", async () => {
  const tokens = await codeTokens("otter-code-mobile", "ottercode://account/callback");
  const revoked = await request("/v1/auth/oauth2/revoke", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: "otter-code-mobile",
      token: tokens.refresh_token,
      token_type_hint: "refresh_token",
    }),
  });
  expect(revoked.status, await revoked.clone().text()).toBe(200);
  expect(
    (
      await request("/v1/auth/code/session", {
        headers: { authorization: `Bearer ${tokens.access_token}` },
      })
    ).status,
  ).toBe(401);
  expect(
    (await request("/otter/session", { headers: { origin: app, cookie: tokens.signed.cookie } }))
      .status,
  ).toBe(200);
});

it("accepts Otterware's Google client without changing the standalone clients", async () => {
  await signIn(true, "suite-google@otter.example", "suite-google");
});

it("derives a separate Mail-compatible device session from Code and revokes it with that grant", async () => {
  const tokens = await codeTokens();
  const exchange = () =>
    request("/v1/auth/suite/session", {
      method: "POST",
      headers: {
        authorization: `Bearer ${tokens.access_token}`,
        "content-type": "application/json",
      },
      body: "{}",
    });
  const response = await exchange();
  expect(response.status, await response.clone().text()).toBe(200);
  const device = (await response.json()) as {
    token: string;
    user: { id: string };
    expiresAt: number;
  };
  expect(device.user.id).toBe(tokens.signed.user.id);
  expect(device.token).not.toBe(tokens.signed.token);
  expect(device.token).not.toBe(tokens.access_token);
  expect(device.expiresAt).toBeLessThanOrEqual(Date.now() + 900_000);
  expect(await (await exchange()).json()).toMatchObject({ token: device.token });
  const me = () =>
    request("/session", { headers: { authorization: `Bearer ${device.token}` } }, true);
  expect(await (await me()).json()).toMatchObject({ user: { id: tokens.signed.user.id } });
  const denied = await request("/v1/auth/suite/session", {
    method: "POST",
    headers: { authorization: `Bearer ${tokens.signed.token}`, "content-type": "application/json" },
    body: "{}",
  });
  expect(denied.status).toBe(401);
  const revoked = await request("/v1/auth/oauth2/revoke", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: "otter-code-web",
      token: tokens.refresh_token,
      token_type_hint: "refresh_token",
    }),
  });
  expect(revoked.status, await revoked.clone().text()).toBe(200);
  expect(await (await me()).json()).toBeNull();
  expect((await exchange()).status).toBe(401);
  expect(
    await (
      await request(
        "/session",
        { headers: { authorization: `Bearer ${tokens.signed.token}` } },
        true,
      )
    ).json(),
  ).not.toBeNull();
});

it("keeps the derived session usable across Code refresh rotation and revokes the current family", async () => {
  const tokens = await codeTokens();
  const derived = await request(
    "/v1/auth/suite/session",
    json({}, { authorization: `Bearer ${tokens.access_token}` }),
  );
  expect(derived.status, await derived.clone().text()).toBe(200);
  const device = (await derived.json()) as { token: string };
  const refresh = await request("/v1/auth/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: "otter-code-web",
      grant_type: "refresh_token",
      refresh_token: tokens.refresh_token,
      resource: "https://relay.code.otterware.app",
    }),
  });
  expect(refresh.status, await refresh.clone().text()).toBe(200);
  const rotated = (await refresh.json()) as { access_token: string; refresh_token: string };
  const reused = await request(
    "/v1/auth/suite/session",
    json({}, { authorization: `Bearer ${rotated.access_token}` }),
  );
  expect(await reused.json()).toMatchObject({ token: device.token });
  const revoked = await request("/v1/auth/oauth2/revoke", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: "otter-code-web",
      token: rotated.refresh_token,
      token_type_hint: "refresh_token",
    }),
  });
  expect(revoked.status, await revoked.clone().text()).toBe(200);
  expect(
    await (
      await request("/session", { headers: { authorization: `Bearer ${device.token}` } }, true)
    ).json(),
  ).toBeNull();
});

it("does not renew the derived native credential beyond the Code access-token expiry", async () => {
  const tokens = await codeTokens();
  const response = await request(
    "/v1/auth/suite/session",
    json({}, { authorization: `Bearer ${tokens.access_token}` }),
  );
  const device = (await response.json()) as { token: string; expiresAt: number };
  const me = await request(
    "/session",
    { headers: { authorization: `Bearer ${device.token}` } },
    true,
  );
  const current = (await me.json()) as { session: { expiresAt: string } };
  expect(new Date(current.session.expiresAt).getTime()).toBe(device.expiresAt);
});
