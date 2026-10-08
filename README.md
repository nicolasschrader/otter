# Otter Accounts

The shared identity service for Otter applications, at https://accounts.otterware.app.

Better Auth on a Cloudflare Worker with a dedicated D1 database. Google is the sign-in
method. Otter Mail and Otter Drive use stable Otter user IDs; each application owns its
data and permissions.

## Development and deployment

`pnpm install`, then `pnpm test`, `pnpm typecheck`, `pnpm lint`, `pnpm fmt:check`,
and `pnpm build`. Tests run the real Worker and D1 with a fake Google signer, a fake
Mail lifecycle service, and real OIDC code/PKCE exchanges. No production data is used.

`wrangler.jsonc` owns the Worker, custom domain, D1 binding and private Mail service
binding. SQL migrations live in `migrations/`. `pnpm run deploy` applies them and deploys. Pushes to `main` run typechecking and the
integration tests in Cloudflare Workers Builds, then apply migrations and deploy.
Production requires `BETTER_AUTH_SECRET`, `GOOGLE_AUTH_CLIENT_SECRET` (the current
Otterware Web client), and the original `GOOGLE_WEB_CLIENT_SECRET` for compatibility.
Retain the original Mail auth secret: existing session signatures and encrypted signing
keys depend on it. Never store secrets or database exports in Git.

## Applications and compatibility

- Issuer: `https://accounts.otterware.app/v1/auth`.
- Discovery: `/v1/auth/.well-known/openid-configuration`.
- Sign-in and account settings: `/otter/sign-in`, `/otter/account`.
- Drive client: `otter-drive`; callback `https://drive.otterware.app/api/auth/callback/otter`.
- Mail browser client: `otter-mail`; callback `https://relay.mail.otterware.app/v1/auth/callback/otter`.
- Both are fixed public clients with S256 PKCE, exact redirects, and `openid profile email`.
- Code clients use OAuth PKCE and canonical Otter IDs. Dynamic registration is disabled.

Accounts cookies use the `__Host-otter-accounts` prefix. Never broaden their domain to
`.otterware.app`, which includes uploaded content. Mail retains its old cookie names/domain
through the private `MailIdentity` Worker entrypoint. Native Mail ID-token sign-in and bearer
sessions continue to work. Mail's browser callback exchanges a code, verifies issuer, audience,
nonce and session, then sets the original Mail cookie for that Accounts session.

Google's existing registered callback stays on the Mail relay. New OAuth flows carry a stored
marker so the callback redirects to Accounts, where the original state cookie is verified.
Gmail permissions, mailbox tokens and preferences remain entirely in Mail.

Mail and Drive use `/otter/session` to automatically reuse a browser login. It exposes only
a boolean, permits credentialed CORS only from the two application origins, and is never cached.
Browser **Sign out of Otter** uses exact-origin POST navigation through Accounts, the Mail
relay and Drive. Each service revokes the session presented by its own cookie and clears it,
including independent sessions preserved during migration. Other browsers, native devices,
CLI sessions and API keys stay signed in. A failed hop stops the flow; it must not silently
claim success. The flow does not rely on best-effort back-channel notification delivery.

The pinned OAuth provider has a small pnpm patch: back-channel requests use `redirect:
"manual"` because Workers rejects `"error"`. Its existing status check rejects redirects;
logout tokens are never forwarded to a redirected URL. A Worker integration assertion
verifies the signed notification actually reaches Drive. Remove the patch when upstream
supports Workers. Browser form pages use `strict-origin` to retain the Origin CSRF check,
and CSP permits only the next service and the fixed final application destination.

Mail's private `IdentityLifecycle` entrypoint disconnects revoked sessions and removes Mail
application data on account deletion. Drive receives signed logout/deletion events. Deletion
fails closed until owned Drive documents/shared drives have been released. Drive's own
sessions and CLI keys remain in Drive; sharing permissions never live in Accounts.

## Initial migration

1. Back up both existing D1 databases privately and record Time Travel bookmarks.
2. Deploy Mail's additive profile tombstone/lifecycle support. Transfer the existing secrets
   privately; never rotate them as part of the move.
3. Create the Accounts D1 schema and deploy with `MAINTENANCE=true`. Check domain/TLS health.
4. Pause Mail account requests with `IDENTITY_MODE=paused`, export a final snapshot, then run
   `node scripts/prepare-import.ts PRIVATE_MAIL.sql PRIVATE_IDENTITY.sql`. This extracts only
   identity tables. Import into a fresh Accounts database; compare every table count and IDs,
   check foreign keys, and retain all session tokens and signing keys.
5. Enable Accounts, enable Mail's Accounts binding, and update Drive's issuer. Verify old
   Mail bearer/cookie sessions, Mail/Drive login redirects, profiles and application counts.
6. Remove stale authentication rows from Mail while keeping its application profiles. After
   Accounts accepts writes, fix forward: switching to the old identity database would lose
   subsequent sign-ins, session revocations and account changes.

## Google Cloud project and Calendar integration

The shared Google project is [Otterware](https://console.cloud.google.com/home/dashboard?project=otterware),
ID `otterware`, number `997327858649`.
Google's Calendar API is enabled. Mail/Drive keep this service's existing issuer, database,
canonical user IDs, sessions and signing keys. New Google sign-ins use
`997327858649-hvcu3vfk5m83q9jid8g17pv6etmc491v.apps.googleusercontent.com`;
the original Mail Web and native audiences remain trusted for existing apps.

Calendar's Google Desktop client is
`997327858649-lp9asje3r9shdf2iia4ce0vgbm0613n5.apps.googleusercontent.com`.
Its ID and secret are stored as `T3CODE_GOOGLE_CLIENT_ID` (variable) and
`T3CODE_GOOGLE_CLIENT_SECRET` (secret) in `otterware-app/otter-calendar` GitHub settings.
`GOOGLE_CALENDAR_CLIENT_ID` trusts its ID tokens for native Otter sign-in. The Calendar API
grant stays in Calendar; shared identity receives only the Google ID token.
Google branding is verified; sensitive/restricted data-access review still requires updated
demo evidence and Google approval. Mail's existing video is https://youtu.be/BDEHA3mwF9Y,
but it shows the previous project IDs and does not cover Calendar's new client/scopes.

For a browser/CLI OIDC integration, use discovery at
`https://accounts.otterware.app/v1/auth/.well-known/openid-configuration`,
S256 PKCE and `openid profile email`. Use the Otter `sub` as the canonical account ID.
Dynamic client registration is disabled: add a fixed `otter-calendar` client in a SQL migration
once Calendar's exact callback/logout URLs and lifecycle endpoints are implemented.
Mail and Drive's existing registration, origins, cookies and lifecycle hooks stay unchanged.

Otterware on a laptop reuses Code's authorization through `POST /v1/auth/suite/session`.
This returns a separate native Accounts session for the same canonical identity, bounded
by the current access-token expiry. It never exposes the browser session token. Mail
accepts it through its existing native API; Drive exchanges it for a local native/browser
session. Code grant revocation deletes the derived Accounts session and runs the existing
Mail/Drive lifecycle hooks. Gmail and Calendar provider grants remain in their applications.
The exchange does not move provider credentials to a fleet server.
