# Otter Accounts

Use pnpm. Before shipping run `pnpm fmt`, `pnpm lint`, `pnpm typecheck`, `pnpm test`,
and `pnpm build`. Test authentication behavior in the local Worker runtime with fake
Google identities, never real user accounts.

Preserve canonical user IDs, existing session tokens, signing keys and secrets during
migration. Do not broaden cookies to `.otterware.app`: Drive serves executable uploaded
content on a sibling origin. Keep Mail's installed clients compatible through its
private service-binding adapter. Application data and permissions belong in app repos.

Never commit database exports or credentials. Apply database migrations before deploying.
