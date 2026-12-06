-- Drive's signing keys (Better Auth's jwt plugin): it signs what it tells Otter's relay, which
-- checks them at /api/auth/jwks. The private keys are encrypted with BETTER_AUTH_SECRET.
CREATE TABLE IF NOT EXISTS "jwks" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "publicKey" TEXT NOT NULL,
  "privateKey" TEXT NOT NULL,
  "createdAt" DATE NOT NULL,
  "expiresAt" DATE,
  "alg" TEXT,
  "crv" TEXT
);
