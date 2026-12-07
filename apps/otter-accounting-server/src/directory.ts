/**
 * The directory beside the ledgers (D1): who has an Accounting session, which workspaces exist
 * and who may reach each as what. It holds no line of any ledger.
 */

import type { Actor, Workspace, WorkspaceKind, WorkspaceRole } from "@otter/contracts/accounting";

export const MAX_WORKSPACES = 20;
/** How long a session answers before the app asks the relay again: how long a signed-out Otter session still reaches Accounting. */
export const SESSION_MS = 60 * 60_000;

type WorkspaceRow = {
  id: string;
  name: string;
  kind: WorkspaceKind;
  currency: string;
  created_at: number;
  role: WorkspaceRole;
};

const toWorkspace = (row: WorkspaceRow): Workspace => ({
  id: row.id,
  name: row.name,
  kind: row.kind,
  currency: row.currency,
  role: row.role,
  createdAt: new Date(row.created_at).toISOString(),
});

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** A session for the Otter account `user`, until `until` at the latest. Only its hash is kept. */
export async function startSession(
  db: D1Database,
  user: Actor & { email: string },
  until: number,
): Promise<{ token: string; expiresAt: number }> {
  const now = Date.now();
  const token = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  const expiresAt = Math.min(until, now + SESSION_MS);
  await db.batch([
    db
      .prepare(
        `INSERT INTO user (id, email, name, created_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET email = excluded.email, name = excluded.name`,
      )
      .bind(user.id, user.email, user.name, now),
    db.prepare("DELETE FROM session WHERE user_id = ? AND expires_at < ?").bind(user.id, now),
    db
      .prepare("INSERT INTO session (token_hash, user_id, expires_at) VALUES (?, ?, ?)")
      .bind(await sha256(token), user.id, expiresAt),
  ]);
  return { token, expiresAt };
}

export async function sessionActor(db: D1Database, token: string): Promise<Actor | null> {
  return db
    .prepare(
      `SELECT u.id, u.name FROM session s JOIN user u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ?`,
    )
    .bind(await sha256(token), Date.now())
    .first<Actor>();
}

const MINE = `SELECT w.*, m.role FROM workspace w JOIN member m ON m.workspace_id = w.id WHERE m.user_id = ?`;

/** The user's workspaces. Someone new starts with a Personal one. */
export async function workspaces(db: D1Database, userId: string): Promise<Workspace[]> {
  const list = async () =>
    (await db.prepare(`${MINE} ORDER BY w.created_at`).bind(userId).all<WorkspaceRow>()).results;
  let rows = await list();
  if (!rows.length) {
    const id = crypto.randomUUID();
    const now = Date.now();
    // Both only when they still have none: asked twice at once, one Personal is made.
    await db.batch([
      db
        .prepare(
          `INSERT INTO workspace (id, name, kind, currency, created_at)
           SELECT ?, 'Personal', 'personal', 'EUR', ?
           WHERE NOT EXISTS (SELECT 1 FROM member WHERE user_id = ?)`,
        )
        .bind(id, now, userId),
      db
        .prepare(
          `INSERT INTO member (workspace_id, user_id, role, created_at)
           SELECT ?, ?, 'owner', ? WHERE EXISTS (SELECT 1 FROM workspace WHERE id = ?)`,
        )
        .bind(id, userId, now, id),
    ]);
    rows = await list();
  }
  return rows.map(toWorkspace);
}

export async function workspace(
  db: D1Database,
  userId: string,
  id: string,
): Promise<Workspace | null> {
  const row = await db.prepare(`${MINE} AND w.id = ?`).bind(userId, id).first<WorkspaceRow>();
  return row && toWorkspace(row);
}

export async function createWorkspace(
  db: D1Database,
  userId: string,
  input: { name: string; kind: WorkspaceKind; currency: string },
): Promise<Workspace | null> {
  const id = crypto.randomUUID();
  const now = Date.now();
  await db.batch([
    db
      .prepare(
        `INSERT INTO workspace (id, name, kind, currency, created_at)
         SELECT ?, ?, ?, ?, ?
         WHERE (SELECT COUNT(*) FROM member WHERE user_id = ? AND role = 'owner') < ?`,
      )
      .bind(id, input.name, input.kind, input.currency, now, userId, MAX_WORKSPACES),
    db
      .prepare(
        `INSERT INTO member (workspace_id, user_id, role, created_at)
         SELECT ?, ?, 'owner', ? WHERE EXISTS (SELECT 1 FROM workspace WHERE id = ?)`,
      )
      .bind(id, userId, now, id),
  ]);
  return workspace(db, userId, id);
}

export async function renameWorkspace(db: D1Database, id: string, name: string): Promise<void> {
  await db.prepare("UPDATE workspace SET name = ? WHERE id = ?").bind(name, id).run();
}

export async function deleteWorkspace(db: D1Database, id: string): Promise<void> {
  await db.batch([
    db.prepare("DELETE FROM member WHERE workspace_id = ?").bind(id),
    db.prepare("DELETE FROM workspace WHERE id = ?").bind(id),
  ]);
}
