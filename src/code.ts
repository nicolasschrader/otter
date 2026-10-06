/** Code uses OAuth access tokens; Mail's native session-token adapter stays separate. */
import { getOAuthProviderApi, type OAuthOptions } from "@better-auth/oauth-provider";
import { APIError, createAuthEndpoint, createAuthMiddleware } from "better-auth/api";
import { eq, lt } from "drizzle-orm";
import type { Env } from "./env.ts";
import type { Db } from "./store.ts";
import { identityApps, oauthAccessToken, oauthRefreshToken } from "./schema.ts";

const clients = ["otter-code-web", "otter-code-desktop", "otter-code-mobile", "otter-code-cli"];
export const codeRelayOrigin = (env: Env) =>
  env.CODE_RELAY_ORIGIN ?? "https://relay.code.otterware.app";
export const codeOrigin = (env: Env) => env.CODE_ORIGIN ?? "https://code.otterware.app";

export function codeOAuthOptions(env: Env) {
  return {
    loginPage: `${env.BETTER_AUTH_URL}/otter/sign-in`,
    consentPage: `${env.BETTER_AUTH_URL}/otter/consent`,
    scopes: ["openid", "profile", "email", "offline_access"],
    grantTypes: ["authorization_code", "refresh_token"],
    resources: [
      {
        identifier: codeRelayOrigin(env),
        allowedScopes: ["openid", "profile", "email", "offline_access"],
        accessTokenTtl: 900,
      },
    ],
  } satisfies OAuthOptions;
}

export function codeIdentity(env: Env, db: Db) {
  return {
    id: "otter-code-identity",
    hooks: {
      after: [
        {
          matcher: (ctx: { path?: string; body?: unknown }) =>
            ctx.path === "/oauth2/token" &&
            Boolean(
              ctx.body &&
              typeof ctx.body === "object" &&
              "client_id" in ctx.body &&
              clients.includes(String(ctx.body.client_id)),
            ),
          handler: createAuthMiddleware(async (ctx) => {
            const response: unknown = ctx.context.returned;
            if (
              !response ||
              typeof response !== "object" ||
              !("access_token" in response) ||
              typeof response.access_token !== "string" ||
              !("refresh_token" in response) ||
              typeof response.refresh_token !== "string" ||
              !("expires_in" in response) ||
              typeof response.expires_in !== "number"
            )
              return;
            const provider = getOAuthProviderApi(ctx, codeOAuthOptions(env));
            const refreshHash = await provider.hashToken(response.refresh_token, "refresh_token");
            const refresh = await db.query.oauthRefreshToken.findFirst({
              where: eq(oauthRefreshToken.token, refreshHash),
            });
            if (!refresh || refresh.revoked) throw new APIError("INTERNAL_SERVER_ERROR");
            // JWTs normally have no revocation record. Code uses the provider's grant table
            // as well so native sign-out revokes access immediately, without a second identity store.
            await db
              .insert(oauthAccessToken)
              .values({
                id: crypto.randomUUID(),
                token: await provider.hashToken(response.access_token, "access_token"),
                clientId: refresh.clientId,
                userId: refresh.userId,
                sessionId: refresh.sessionId,
                refreshId: refresh.id,
                resources: refresh.resources,
                scopes: refresh.scopes,
                expiresAt: new Date(Date.now() + response.expires_in * 1000),
                createdAt: new Date(),
              })
              .onConflictDoNothing();
            await db.delete(oauthAccessToken).where(lt(oauthAccessToken.expiresAt, new Date()));
          }),
        },
      ],
    },
    endpoints: {
      codeSession: createAuthEndpoint("/code/session", { method: "GET" }, async (ctx) => {
        const header = ctx.headers?.get("authorization");
        if (!header?.startsWith("Bearer ")) throw new APIError("UNAUTHORIZED");
        const claims = await getOAuthProviderApi(
          ctx,
          codeOAuthOptions(env),
        ).requireActiveAccessToken(header.slice(7));
        const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
        if (
          typeof claims.sub !== "string" ||
          !clients.includes(String(claims.azp ?? claims.client_id)) ||
          !audiences.includes(codeRelayOrigin(env)) ||
          claims.cnf
        )
          throw new APIError("UNAUTHORIZED");
        const tokenHash = await getOAuthProviderApi(ctx, codeOAuthOptions(env)).hashToken(
          header.slice(7),
          "access_token",
        );
        const active = await db.query.oauthAccessToken.findFirst({
          where: eq(oauthAccessToken.token, tokenHash),
        });
        if (
          !active ||
          active.revoked ||
          active.expiresAt.getTime() <= Date.now() ||
          !active.refreshId
        )
          throw new APIError("UNAUTHORIZED");
        const grant = await db.query.oauthRefreshToken.findFirst({
          where: eq(oauthRefreshToken.id, active.refreshId),
        });
        if (!grant || grant.revoked || grant.expiresAt.getTime() <= Date.now())
          throw new APIError("UNAUTHORIZED");
        const subject = claims.sub;
        const user = await db.query.user.findFirst({ where: (user) => eq(user.id, subject) });
        if (!user?.emailVerified) throw new APIError("UNAUTHORIZED");
        await db
          .insert(identityApps)
          .values({ userId: user.id, appId: "otter-code" })
          .onConflictDoNothing();
        return ctx.json({
          id: user.id,
          email: user.email,
          name: user.name || null,
          image: user.image,
        });
      }),
    },
  };
}
