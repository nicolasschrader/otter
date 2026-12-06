import { waitUntil } from "cloudflare:workers";
import type { OtterDriveAuth } from "./auth";
import type { AuthenticatedActor, Env } from "./types";

/** What a write touched: the folders and documents whose people hear of it. */
export type Touched = { folders: Set<string>; artifacts: Set<string> };

/**
 * Runs a write through the API and, once it succeeded, tells Otter's relay
 * whose apps should refresh: everyone who could see what it touched before,
 * and everyone who can after (someone it removed, a folder a document left).
 * Working that out or telling the relay never fails the write.
 */
export async function notifying(
  env: Env,
  auth: OtterDriveAuth,
  actor: AuthenticatedActor,
  method: string,
  segments: string[],
  write: () => Promise<Response>,
): Promise<Response> {
  if (["GET", "HEAD", "OPTIONS"].includes(method)) return write();
  // A file of an upload changes nothing anyone sees until the upload completes.
  if (segments[0] === "uploads" && segments[2] === "files") return write();
  const touched = await touchedBy(env, actor, segments).catch(failed(empty()));
  const before = await audience(env, touched).catch(failed<string[]>([]));
  const response = await write();
  if (!response.ok) return response;
  const named =
    (segments[0] === "folders" && !segments[1]) ||
    (segments[0] === "uploads" && segments[2] === "complete")
      ? response.clone()
      : null;
  waitUntil(
    (async () => {
      if (named) await touchedByAnswer(named, touched);
      const after = await audience(env, touched);
      await tellOtter(env, auth, [...new Set([...before, ...after])]);
    })().catch(failed(undefined)),
  );
  return response;
}

const empty = (): Touched => ({ folders: new Set(), artifacts: new Set() });

const failed =
  <T>(value: T) =>
  (error: unknown) => {
    console.error("Could not tell Otter of a change", error);
    return value;
  };

/**
 * What a write is about, from its path: a folder (with its sharing, members
 * and owner), a document (as the API finds it: by id or slug in the actor's
 * folder, else by id), or what a share link opens.
 */
export async function touchedBy(
  env: Env,
  actor: AuthenticatedActor,
  segments: string[],
): Promise<Touched> {
  const touched = empty();
  const [kind, reference] = segments;
  if (!reference) return touched;
  if (kind === "folders") touched.folders.add(reference);
  if (kind === "artifacts") {
    // The same queries as artifactRow, so the same document.
    const row =
      (await env.DB.prepare(
        "SELECT id FROM artifact WHERE folder_id = ? AND (id = ? OR slug = ?) LIMIT 1",
      )
        .bind(actor.folderId, reference, reference)
        .first<{ id: string }>()) ??
      (await env.DB.prepare("SELECT id FROM artifact WHERE id = ?")
        .bind(reference)
        .first<{ id: string }>());
    if (row) touched.artifacts.add(row.id);
  }
  if (kind === "links") {
    const link = await env.DB.prepare(
      "SELECT folder_id, artifact_id FROM share_link WHERE token = ?",
    )
      .bind(reference)
      .first<{ folder_id: string | null; artifact_id: string | null }>();
    if (link?.folder_id) touched.folders.add(link.folder_id);
    if (link?.artifact_id) touched.artifacts.add(link.artifact_id);
  }
  return touched;
}

/** What a write's answer names: a folder just made, or a document just published. */
export async function touchedByAnswer(response: Response, touched: Touched): Promise<void> {
  const body = (await response
    .clone()
    .json()
    .catch(() => null)) as {
    data?: { id?: string; artifact?: { id?: string } };
  } | null;
  if (body?.data?.artifact?.id) touched.artifacts.add(body.data.artifact.id);
  else if (body?.data?.id) touched.folders.add(body.data.id);
}

/**
 * Everyone who can see what was touched now, as their Otter accounts: each
 * folder's drive owner and members, whoever it (or a folder above it) is
 * shared with, and whoever a document is shared with on its own; a document
 * counts in the folder it is in at the time.
 */
export async function audience(env: Env, touched: Touched): Promise<string[]> {
  const accounts = new Set<string>();
  const add = (rows: { accountId: string }[]) => rows.forEach((row) => accounts.add(row.accountId));
  const folders = new Set(touched.folders);
  for (const id of touched.artifacts) {
    const row = await env.DB.prepare("SELECT folder_id FROM artifact WHERE id = ?")
      .bind(id)
      .first<{ folder_id: string }>();
    if (row) folders.add(row.folder_id);
    const shared = await env.DB.prepare(
      `SELECT a.accountId FROM share s JOIN account a ON a.userId = s.user_id
       WHERE s.artifact_id = ? AND a.providerId = 'otter'`,
    )
      .bind(id)
      .all<{ accountId: string }>();
    add(shared.results);
  }
  for (const id of folders) {
    const people = await env.DB.prepare(
      `WITH RECURSIVE up(id, parent_id, owner_user_id) AS (
         SELECT id, parent_id, owner_user_id FROM folder WHERE id = ?
         UNION ALL SELECT f.id, f.parent_id, f.owner_user_id FROM folder f JOIN up ON f.id = up.parent_id
       ), people(user_id) AS (
         SELECT owner_user_id FROM up WHERE parent_id IS NULL
         UNION SELECT m.user_id FROM drive_member m JOIN up ON m.drive_id = up.id WHERE up.parent_id IS NULL
         UNION SELECT s.user_id FROM share s JOIN up ON s.folder_id = up.id
       )
       SELECT a.accountId FROM people p JOIN account a ON a.userId = p.user_id
       WHERE a.providerId = 'otter'`,
    )
      .bind(id)
      .all<{ accountId: string }>();
    add(people.results);
  }
  return [...accounts];
}

/** As many accounts as the relay takes in one message. */
const AT_ONCE = 500;

/**
 * Tells Otter's relay that Drive changed for these Otter accounts, signed
 * with Drive's own key (checked at /api/auth/jwks): their apps refresh what
 * they show. Says nothing of what changed.
 */
export async function tellOtter(env: Env, auth: OtterDriveAuth, users: string[]): Promise<void> {
  const failures: string[] = [];
  for (let start = 0; start < users.length; start += AT_ONCE) {
    const now = Math.floor(Date.now() / 1000);
    const { token } = await auth.api.signJWT({
      body: {
        payload: {
          iss: env.APP_URL,
          aud: "otter-relay",
          iat: now,
          exp: now + 60,
          jti: crypto.randomUUID(),
          event: "otter.drive.changed",
          users: users.slice(start, start + AT_ONCE),
        },
      },
    });
    // Each batch is tried, whatever happened to the one before.
    const response = await fetch(`${env.MAIL_AUTH_URL}/push/drive`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10_000),
    }).catch((error: unknown) => error);
    if (!(response instanceof Response)) failures.push(String(response));
    else if (!response.ok) failures.push(`answered ${response.status}`);
  }
  if (failures.length) throw new Error(`Otter's relay: ${failures.join("; ")}`);
}
