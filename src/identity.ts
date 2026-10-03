/** Browser sign-in and account management for the shared Otter identity. */
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { html } from "hono/html";
import { HTTPException } from "hono/http-exception";

import { identityApps } from "./schema.ts";
import { icon, page } from "./page.ts";
import type { App } from "./env.ts";
import { continueLogout, endSession, logoutDestination, requireOrigin } from "./browser.ts";

const routes = new Hono<App>();

// A credentialed check only exposes whether this browser can reuse its login.
routes.get("/session", async (c) => {
  const origin = c.req.header("origin") ?? "";
  if (![c.env.APP_ORIGIN, c.env.DRIVE_ORIGIN, c.env.SITE_ORIGIN].includes(origin))
    throw new HTTPException(403);
  c.header("Access-Control-Allow-Origin", origin);
  c.header("Access-Control-Allow-Credentials", "true");
  c.header("Vary", "Origin");
  const found = await c.var.auth.api.getSession({ headers: c.req.raw.headers });
  return c.json({ signedIn: Boolean(found) });
});

routes.post("/sign-out", async (c) => {
  requireOrigin(c, [
    c.env.APP_ORIGIN,
    c.env.MAIL_AUTH_URL,
    c.env.DRIVE_ORIGIN,
    c.env.BETTER_AUTH_URL,
  ]);
  const app = await logoutDestination(c);
  await endSession(c);
  return continueLogout(c, `${c.env.MAIL_AUTH_URL}/v1/auth/browser-sign-out`, app);
});

const script = `
const message = document.querySelector('#message');
async function request(path, body) {
  message.textContent = '';
  const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.message || data.error || 'Please try again.');
  return data;
}
document.querySelector('#sign-in')?.addEventListener('click', async event => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    const retry = new URL(location.href);
    retry.searchParams.delete('error');
    retry.searchParams.delete('error_description');
    const data = await request('/v1/auth/sign-in/social', {
      provider: 'google', callbackURL: location.origin + '/otter/account',
      errorCallbackURL: retry.href, disableRedirect: true,
      ...(document.body.dataset.query ? { oauth_query: document.body.dataset.query } : {}),
    });
    if (!data.url) throw new Error('Could not start sign-in.');
    location.assign(data.url);
  } catch (error) { message.textContent = error.message; button.disabled = false; }
});
document.querySelector('#consent')?.addEventListener('submit', async event => {
  event.preventDefault();
  try {
    const data = await request('/v1/auth/oauth2/consent', { accept: event.submitter.value === 'accept', oauth_query: document.body.dataset.query });
    if (data.url) location.assign(data.url);
    else if (data.redirect_uri) location.assign(data.redirect_uri);
  } catch (error) { message.textContent = error.message; }
});
const dialog = document.querySelector('#delete-dialog');
document.querySelector('#delete-open')?.addEventListener('click', () => dialog.showModal());
document.querySelector('#delete-cancel')?.addEventListener('click', () => dialog.close());
document.querySelector('#confirmation')?.addEventListener('input', event => {
  document.querySelector('#delete-submit').disabled = event.target.value !== 'DELETE';
});
document.querySelector('#delete')?.addEventListener('submit', async event => {
  event.preventDefault();
  const button = event.submitter;
  const errorMessage = document.querySelector('#delete-message');
  button.disabled = true;
  errorMessage.textContent = '';
  try {
    await request('/otter/delete-account', { confirmation: document.querySelector('#confirmation').value });
    location.assign('/otter/sign-in?deleted=1');
  } catch (error) { errorMessage.textContent = error.message; button.disabled = false; }
});
`;

routes.get("/sign-in", async (c) => {
  const query = new URL(c.req.url).searchParams;
  const error = query.get("error");
  query.delete("error");
  query.delete("error_description");
  if (
    !query.has("client_id") &&
    !error &&
    (await c.var.auth.api.getSession({ headers: c.req.raw.headers }))
  )
    return c.redirect("/otter/account");
  return page(
    c,
    "Welcome to Otter",
    html`
      <p>One account for Mail and Drive.<br />Everything you need, together.</p>
      ${query.has("deleted") ? html`<p class="notice" role="status">Your Otter account has been deleted.</p>` : ""}
      ${error ? html`<p class="notice" role="status">${error === "access_denied" ? "Sign-in was cancelled. You can try again when you’re ready." : "Sign-in couldn't be completed. Please try again."}</p>` : ""}
      <button id="sign-in" class="wide">${icon("google")}Continue with Google</button>
      <p class="fine">Your mail and files stay in their own apps.</p>
    `,
    script,
    query.has("client_id") ? query.toString() : "",
  );
});

routes.get("/consent", (c) => {
  const query = new URL(c.req.url).searchParams;
  if (query.get("client_id") !== "otter-drive")
    throw new HTTPException(400, { message: "Unknown app." });
  return page(
    c,
    "Continue to Otter Drive",
    html`
      <p>
        Otter Drive will receive your account ID, name, email address, and profile picture. Your
        mail stays in Otter Mail.
      </p>
      <form id="consent" class="consent-actions">
        <button value="accept">Continue</button
        ><button class="secondary" value="deny">Cancel</button>
      </form>
    `,
    script,
    query.toString(),
  );
});

routes.get("/account", async (c) => {
  const found = await c.var.auth.api.getSession({ headers: c.req.raw.headers });
  if (!found) return c.redirect("/otter/sign-in");
  const linked = await c.var.db.query.identityApps.findFirst({
    where: eq(identityApps.userId, found.user.id),
  });
  const fresh = Date.now() - found.session.createdAt.getTime() <= 10 * 60_000;
  return page(
    c,
    "Your Otter account",
    html`
      <header class="account-header">
        <h1>Your account</h1>
        <p>One place for your Otter account.</p>
      </header>
      <section class="profile" aria-label="Profile">
        <span class="avatar" aria-hidden="true"
          >${(found.user.name || found.user.email).slice(0, 1).toUpperCase()}</span
        >
        <div class="profile-text">
          <div class="profile-name">${found.user.name || "Otter account"}</div>
          <div class="profile-email">${found.user.email}</div>
        </div>
        <span class="badge">${icon("google")}Google account</span>
      </section>
      <section aria-labelledby="apps-title">
        <h2 id="apps-title">Your apps</h2>
        <nav class="apps" aria-label="Your apps">
          <a class="app" href=${c.env.APP_ORIGIN}
            ><span class="app-mark">${icon("mail")}</span
            ><span><strong>Otter Mail</strong><small>Open your inbox</small></span
            ><span class="arrow">${icon("arrow")}</span></a
          >
          <a class="app" href=${c.env.DRIVE_ORIGIN}
            ><span class="app-mark">${icon("drive")}</span
            ><span><strong>Otter Drive</strong><small>Open your files</small></span
            ><span class="arrow">${icon("arrow")}</span></a
          >
        </nav>
        <p class="fine"><a href=${c.env.SITE_ORIGIN}>More about Otterware's apps</a></p>
      </section>
      <section class="settings" aria-label="Account settings">
        <div class="row">
          <div>
            <h2>Sign out</h2>
            <p>Mail and Drive in this browser.<br />Your other devices stay signed in.</p>
          </div>
          <form method="post" action="/otter/sign-out">
            <input type="hidden" name="app" value="accounts" /><button class="secondary">
              Sign out of Otter
            </button>
          </form>
        </div>
        <div class="row">
          <div>
            <h2>Delete account</h2>
            <p>Permanently remove your account and synced data.</p>
          </div>
          <button id="delete-open" class="danger-link">Delete account…</button>
        </div>
      </section>
      <dialog id="delete-dialog" aria-labelledby="delete-title">
        <h2 id="delete-title">Delete your Otter account?</h2>
        <p>
          This removes your account, synced Mail settings and mailbox list, and signs out your
          devices. Your email stays with your mail provider.
        </p>
        ${linked ? html`<p>This also removes your Drive access and API keys. First delete your personal documents and transfer or delete shared drives you own. Documents in other people's shared drives stay with them.</p>` : ""}
        ${
          fresh
            ? ""
            : html`<p>For your security, sign in again before deleting your account.</p>
                <button id="sign-in" class="secondary wide">${icon("google")}Sign in again</button>`
        }
        <form id="delete">
          <label for="confirmation">Type DELETE to confirm</label
          ><input
            id="confirmation"
            autocomplete="off"
            required
            pattern="DELETE"
            ${fresh ? "" : "disabled"}
          />
          <p id="delete-message" role="alert"></p>
          <div class="dialog-actions">
            <button id="delete-cancel" type="button" class="secondary" autofocus>Cancel</button
            ><button id="delete-submit" class="danger" disabled>Delete account</button>
          </div>
        </form>
      </dialog>
    `,
    script,
    "",
    "account",
  );
});

routes.post("/delete-account", async (c) => {
  if (c.req.header("origin") !== new URL(c.env.BETTER_AUTH_URL).origin) {
    throw new HTTPException(403, {
      message: "Open your Otter account page to delete your account.",
    });
  }
  const found = await c.var.auth.api.getSession({ headers: c.req.raw.headers });
  if (!found) throw new HTTPException(401, { message: "Sign in first." });
  if (Date.now() - found.session.createdAt.getTime() > 10 * 60_000) {
    throw new HTTPException(403, { message: "Sign in again before deleting your account." });
  }
  const body = await c.req.json<{ confirmation?: string }>();
  if (body.confirmation !== "DELETE")
    throw new HTTPException(400, { message: "Type DELETE to confirm." });
  const linked = await c.var.db.query.identityApps.findFirst({
    where: eq(identityApps.userId, found.user.id),
  });
  if (linked) {
    const now = Math.floor(Date.now() / 1000);
    const { token } = await c.var.auth.api.signJWT({
      body: {
        payload: {
          sub: found.user.id,
          aud: "otter-drive",
          iat: now,
          exp: now + 60,
          jti: crypto.randomUUID(),
          event: "otter.account.delete",
        },
      },
    });
    // Fail closed: don't delete the identity until Drive has released it.
    const response = await fetch(`${c.env.DRIVE_ORIGIN}/api/identity/delete`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(15_000),
    }).catch(() => {
      throw new HTTPException(409, {
        message: "Drive is unavailable. Your account has not been deleted; please try again.",
      });
    });
    if (!response.ok) {
      const data = (await response.json().catch(() => ({}))) as { message?: string };
      throw new HTTPException(409, {
        message: data.message ?? "Drive couldn't release this account. Please try again.",
      });
    }
    await c.var.db.delete(identityApps).where(eq(identityApps.userId, found.user.id));
  }
  return c.var.auth.api.deleteUser({ headers: c.req.raw.headers, body: {}, asResponse: true });
});

export default routes;
