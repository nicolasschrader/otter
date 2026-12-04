import type { OtterDriveAuth } from './auth'
import type { AuthenticatedActor, Env } from './types'

/** What a write touched: the folders and documents whose people hear of it. */
export type Touched = { folders: Set<string>; artifacts: Set<string> }

const write = (method: string) => !['GET', 'HEAD', 'OPTIONS'].includes(method)

/**
 * What a request to the API is about to change, read from its path: a folder
 * (with its sharing, members and owner), or a document (by id or by slug in
 * the actor's folder). Asked before and after the write, so people who lose
 * access, or the folder a document leaves, hear of it too.
 */
export async function touchedBy(
  env: Env,
  actor: AuthenticatedActor,
  method: string,
  segments: string[],
  touched: Touched = { folders: new Set(), artifacts: new Set() },
): Promise<Touched> {
  if (!write(method)) return touched
  const [kind, reference] = segments
  if (kind === 'folders' && reference) touched.folders.add(reference)
  if (kind === 'artifacts' && reference) {
    const row = await env.DB.prepare(
      'SELECT id, folder_id FROM artifact WHERE id = ? OR (slug = ? AND folder_id = ?)',
    )
      .bind(reference, reference, actor.folderId)
      .first<{ id: string; folder_id: string }>()
    if (row) {
      touched.artifacts.add(row.id)
      touched.folders.add(row.folder_id)
    }
  }
  return touched
}

/** What a write's answer names: a folder just made, or a document just published. */
export async function touchedByAnswer(
  response: Response,
  touched: Touched,
): Promise<Touched> {
  const body = (await response
    .clone()
    .json()
    .catch(() => null)) as {
    data?: { id?: string; artifact?: { id?: string; folderId?: string } }
  } | null
  const artifact = body?.data?.artifact
  if (artifact?.id && artifact.folderId) {
    touched.artifacts.add(artifact.id)
    touched.folders.add(artifact.folderId)
  } else if (body?.data?.id) touched.folders.add(body.data.id)
  return touched
}

/**
 * Everyone who can see what was touched, as their Otter accounts: each
 * folder's drive owner and members, whoever it (or a folder above it) is
 * shared with, and whoever a document is shared with on its own.
 */
export async function audience(env: Env, touched: Touched): Promise<string[]> {
  const people = new Set<string>()
  const add = (rows: { user_id: string | null }[]) =>
    rows.forEach((row) => row.user_id && people.add(row.user_id))
  for (const id of touched.artifacts) {
    const rows = await env.DB.prepare(
      'SELECT user_id FROM share WHERE artifact_id = ?',
    )
      .bind(id)
      .all<{ user_id: string | null }>()
    add(rows.results)
  }
  for (const id of touched.folders) {
    const rows = await env.DB.prepare(
      `WITH RECURSIVE up(id, parent_id, owner_user_id) AS (
         SELECT id, parent_id, owner_user_id FROM folder WHERE id = ?
         UNION ALL SELECT f.id, f.parent_id, f.owner_user_id FROM folder f JOIN up ON f.id = up.parent_id
       )
       SELECT owner_user_id AS user_id FROM up WHERE parent_id IS NULL
       UNION SELECT m.user_id FROM drive_member m JOIN up ON m.drive_id = up.id WHERE up.parent_id IS NULL
       UNION SELECT s.user_id FROM share s JOIN up ON s.folder_id = up.id`,
    )
      .bind(id)
      .all<{ user_id: string | null }>()
    add(rows.results)
  }
  if (!people.size) return []
  const ids = [...people]
  const accounts = await env.DB.prepare(
    `SELECT DISTINCT accountId FROM account WHERE providerId = 'otter' AND userId IN (${ids.map(() => '?').join(',')})`,
  )
    .bind(...ids)
    .all<{ accountId: string }>()
  return accounts.results.map((row) => row.accountId)
}

/**
 * Tells Otter's relay that Drive changed for these Otter accounts, signed
 * with Drive's own key (checked at /api/auth/jwks): their apps refresh what
 * they show. Says nothing of what changed.
 */
export async function tellOtter(
  env: Env,
  auth: OtterDriveAuth,
  users: string[],
): Promise<void> {
  if (!users.length) return
  const now = Math.floor(Date.now() / 1000)
  const { token } = await auth.api.signJWT({
    body: {
      payload: {
        iss: env.APP_URL,
        aud: 'otter-relay',
        iat: now,
        exp: now + 60,
        jti: crypto.randomUUID(),
        event: 'otter.drive.changed',
        users,
      },
    },
  })
  await fetch(`${env.MAIL_AUTH_URL}/push/drive`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(10_000),
  })
}
