/** Browser logout visits each cookie owner, including sessions predating Accounts. */
import type { Context } from "hono";
import { html, raw } from "hono/html";
import { HTTPException } from "hono/http-exception";
import type { App } from "./env.ts";

export function requireOrigin(c: Context<App>, allowed: string[]) {
  if (!allowed.includes(c.req.header("origin") ?? ""))
    throw new HTTPException(403, { message: "Start sign-out from Otter." });
}

export async function logoutDestination(c: Context<App>) {
  const app = (await c.req.parseBody()).app;
  if (app !== "mail" && app !== "drive" && app !== "accounts")
    throw new HTTPException(400, { message: "Unknown app." });
  return app;
}

export function continueLogout(c: Context<App>, target: string, app: string) {
  const nonce = crypto.randomUUID();
  const destination =
    app === "mail"
      ? c.env.APP_ORIGIN
      : app === "drive"
        ? c.env.DRIVE_ORIGIN
        : c.env.BETTER_AUTH_URL;
  c.header("Cache-Control", "no-store");
  // Form POSTs under no-referrer carry Origin: null. Keep the origin for
  // the next service's CSRF check without sharing this page's path or query.
  c.header("Referrer-Policy", "strict-origin");
  c.header(
    "Content-Security-Policy",
    // Browsers apply form-action to Drive's final redirect as well as the POST.
    `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; form-action ${new URL(target).origin} ${destination}; frame-ancestors 'none'; base-uri 'none'`,
  );
  return c.html(html`<!doctype html>
    <html lang="en">
      <head>
        <meta name="viewport" content="width=device-width,initial-scale=1" />
        <title>Signing out · Otter</title>
        <style nonce="${nonce}">
          :root {
            color-scheme: light dark;
            font-family: system-ui;
          }
          body {
            max-width: 420px;
            margin: 20vh auto;
            padding: 24px;
          }
          button {
            font: inherit;
            padding: 12px 20px;
          }
        </style>
      </head>
      <body>
        <h1>Signing out of Otter</h1>
        <p>Ending Mail and Drive sessions in this browser.</p>
        <form method="post" action="${target}">
          <input type="hidden" name="app" value="${app}" /><button>Continue signing out</button>
        </form>
        <script nonce="${nonce}">
          ${raw("document.querySelector('form').requestSubmit();")};
        </script>
      </body>
    </html>`);
}

export async function endSession(c: Context<App>) {
  // The caller checks the browser's Origin before invoking the auth endpoint.
  const headers = new Headers(c.req.raw.headers);
  headers.set("origin", new URL(c.req.url).origin);
  headers.set("content-type", "application/json");
  headers.delete("content-length");
  headers.delete("authorization"); // Browser logout never consumes a device bearer token.
  const response = await c.var.auth.handler(
    new Request(new URL("/v1/auth/sign-out", c.req.url), {
      method: "POST",
      headers,
      body: "{}",
    }),
  );
  if (!response.ok)
    throw new HTTPException(502, { message: "Could not sign out. Please try again." });
  for (const cookie of response.headers.getSetCookie())
    c.header("Set-Cookie", cookie, { append: true });
}
