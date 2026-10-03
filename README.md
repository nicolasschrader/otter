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
Production requires the `BETTER_AUTH_SECRET` and `GOOGLE_WEB_CLIENT_SECRET` secrets.
Retain the original Mail auth secret: existing session signatures and encrypted signing
keys depend on it. Never store secrets or database exports in Git.

## Applications and compatibility

- Issuer: `https://accounts.otterware.app/v1/auth`.
- Discovery: `/v1/auth/.well-known/openid-configuration`.
- Sign-in and account settings: `/otter/sign-in`, `/otter/account`.
- Drive client: `otter-drive`; callback `https://drive.otterware.app/api/auth/callback/otter`.
- Mail browser client: `otter-mail`; callback `https://relay.mail.otterware.app/v1/auth/callback/otter`.
- Both are fixed public clients with S256 PKCE, exact redirects, and `openid profile email`.
- Dynamic registration is disabled. Code still uses Clerk and is not connected yet.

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
