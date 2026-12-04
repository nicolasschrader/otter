import { createLocalJWKSet, jwtVerify } from 'jose'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAuth } from './auth'
import { audience, tellOtter, touchedBy, touchedByAnswer } from './changes'
import { Database } from './test-database'
import type { AuthenticatedActor, Env } from './types'

vi.mock('cloudflare:workers', () => ({ waitUntil: vi.fn() }))

let db: Database, env: Env
const now = '2026-01-01'
beforeEach(() => {
  db = new Database()
  env = {
    DB: db as unknown as D1Database,
    APP_URL: 'http://drive.test',
    MAIL_AUTH_URL: 'http://relay.test',
    BETTER_AUTH_SECRET: 'test-secret-at-least-thirty-two-characters',
    OTTER_AUTH_URL: 'http://issuer.test/v1/auth',
  } as Env
  const run = (sql: string, ...values: (string | null)[]) =>
    db.sqlite.prepare(sql).run(...values)
  // Each person's Otter account is `otter-<name>`.
  for (const id of [
    'owner',
    'member',
    'folder-guest',
    'doc-guest',
    'stranger',
  ]) {
    run(
      'INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES(?,?,?,1,?,?)',
      id,
      id,
      `${id}@example.com`,
      now,
      now,
    )
    run(
      "INSERT INTO account(id,accountId,providerId,userId,createdAt,updatedAt) VALUES(?,?,'otter',?,?,?)",
      `account-${id}`,
      `otter-${id}`,
      id,
      now,
      now,
    )
  }
  const folder = (id: string, parent: string | null, kind = 'folder') =>
    run(
      'INSERT INTO folder(id,name,slug,owner_user_id,parent_id,kind,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)',
      id,
      id,
      id,
      'owner',
      parent,
      kind,
      now,
      now,
    )
  folder('team', null, 'shared')
  folder('plans', 'team')
  folder('q4', 'plans')
  folder('other', null, 'personal')
  run(
    "INSERT INTO drive_member(id,drive_id,email,user_id,role,created_at) VALUES('m1','team','member@example.com','member','editor',?)",
    now,
  )
  // Invited by email, with no account yet: nobody to tell.
  run(
    "INSERT INTO drive_member(id,drive_id,email,user_id,role,created_at) VALUES('m2','team','new@example.com',NULL,'viewer',?)",
    now,
  )
  run(
    "INSERT INTO share(id,folder_id,email,user_id,role,created_at,updated_at) VALUES('s1','plans','folder-guest@example.com','folder-guest','viewer',?,?)",
    now,
    now,
  )
  run(
    `INSERT INTO artifact(id,folder_id,owner_user_id,created_by_actor_type,created_by_actor_id,slug,title,state,version_count,created_at,updated_at)
     VALUES('doc','q4','owner','user','owner','roadmap','Roadmap','published',0,?,?)`,
    now,
    now,
  )
  run(
    "INSERT INTO share(id,artifact_id,email,user_id,role,created_at,updated_at) VALUES('s2','doc','doc-guest@example.com','doc-guest','viewer',?,?)",
    now,
    now,
  )
})
afterEach(() => {
  db.sqlite.close()
  vi.unstubAllGlobals()
})

const actor = { folderId: 'q4' } as AuthenticatedActor
const sorted = (list: string[]) => [...list].sort()

describe('who hears of a change', () => {
  it('everyone who sees a document: its drive, the folders above it, and its own sharing', async () => {
    const touched = await touchedBy(env, actor, 'PATCH', [
      'artifacts',
      'roadmap',
    ])
    expect(sorted(await audience(env, touched))).toEqual([
      'otter-doc-guest',
      'otter-folder-guest',
      'otter-member',
      'otter-owner',
    ])
  })

  it('a folder made, by the answer that names it; nothing for a read', async () => {
    const touched = await touchedBy(env, actor, 'POST', ['folders'])
    await touchedByAnswer(Response.json({ data: { id: 'other' } }), touched)
    expect(await audience(env, touched)).toEqual(['otter-owner'])
    expect(
      await audience(
        env,
        await touchedBy(env, actor, 'GET', ['artifacts', 'doc']),
      ),
    ).toEqual([])
  })
})

describe('telling Otter', () => {
  it("signs who to tell with Drive's own key, which the relay checks at /api/auth/jwks", async () => {
    const auth = createAuth(env)
    const sent: Request[] = []
    vi.stubGlobal('fetch', async (input: RequestInfo, init?: RequestInit) => {
      sent.push(new Request(input, init))
      return new Response(null, { status: 204 })
    })
    await tellOtter(env, auth, ['otter-owner', 'otter-member'])
    // Drive's auth also reads Otter's sign-in discovery as it starts; only the relay matters here.
    const told = sent.filter((r) => r.url.startsWith('http://relay.test'))
    expect(told.map((r) => `${r.method} ${r.url}`)).toEqual([
      'POST http://relay.test/push/drive',
    ])
    const token = told[0]!.headers.get('authorization')!.slice('Bearer '.length)
    const keys = createLocalJWKSet(
      (await auth.api.getJwks()) as Parameters<typeof createLocalJWKSet>[0],
    )
    const { payload } = await jwtVerify(token, keys, {
      issuer: 'http://drive.test',
      audience: 'otter-relay',
    })
    expect(payload).toMatchObject({
      event: 'otter.drive.changed',
      users: ['otter-owner', 'otter-member'],
    })
  })

  it('has no token to give a signed-in session', async () => {
    const auth = createAuth(env)
    const response = await auth.handler(
      new Request('http://drive.test/api/auth/token'),
    )
    expect(response.status).toBe(404)
  })
})
