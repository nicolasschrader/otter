/** Prepare a private, auth-only import from Wrangler's Mail SQL export. */
import { DatabaseSync } from "node:sqlite";
import { readFileSync, writeFileSync } from "node:fs";

const [source, destination] = process.argv.slice(2);
if (!source || !destination)
  throw new Error("Usage: node scripts/prepare-import.ts mail.sql identity.sql");
const db = new DatabaseSync(":memory:");
// Wrangler exports tables alphabetically. This affects only our in-memory reader.
db.exec("PRAGMA foreign_keys=OFF");
db.exec(readFileSync(source, "utf8"));
const tables = [
  "user",
  "session",
  "account",
  "verification",
  "jwks",
  "oauth_client",
  "oauth_resource",
  "oauth_client_resource",
  "oauth_refresh_token",
  "oauth_access_token",
  "oauth_consent",
  "oauth_client_assertion",
  "identity_apps",
];
const literal = (value: unknown): string => {
  if (value === null) return "NULL";
  if (typeof value === "number" || typeof value === "bigint") return String(value);
  if (typeof value === "string") return `'${value.replaceAll("'", "''")}'`;
  throw new Error("Unsupported SQLite value");
};
const statements: string[] = [];
const counts: Record<string, number> = {};
for (const table of tables) {
  const rows = db.prepare(`SELECT * FROM "${table}"`).all();
  counts[table] = rows.length;
  for (const row of rows) {
    // Only the fixed Drive client exists in a fresh Accounts schema. Preserve its
    // exact production registration; the new Mail registration is a different ID.
    const insert = table === "oauth_client" ? "INSERT OR REPLACE" : "INSERT";
    statements.push(
      `${insert} INTO "${table}" (${Object.keys(row)
        .map((key) => `"${key}"`)
        .join(",")}) VALUES (${Object.values(row).map(literal).join(",")});`,
    );
  }
}
writeFileSync(destination, statements.join("\n") + "\n", { mode: 0o600 });
console.log(JSON.stringify({ tables: counts, statements: statements.length }));
db.close();
