/**
 * Agent chats (contracts' chats.ts), the account's (agent-sync.ts): read from this device's copy,
 * a chat and each of its turns an entry. The renderer saves each change as it comes, sending
 * only the turns that changed: a long chat that streams writes one turn, not itself whole.
 */

import { chatKey, type ChatRecord, type TurnRecord } from "@otter/contracts/agent-sync";
import {
  LOCAL_AGENT_KINDS,
  type Chat,
  type ChatListing,
  type ChatMessageMatch,
  type ChatSave,
  type ChatTurn,
} from "@otter/contracts/chats";
import { matchMessage, messageSnippet, messageTokens } from "@otter/shared/chat-search";

import { platform } from "../platform.ts";
import { agentDb, deviceId, entry, mutate, onSynced } from "./agent-sync.ts";
import { getProviderSettings } from "./agent/settings.ts";
import { logger } from "../logger.ts";
import { getOtterUser } from "./otter-account.ts";

export { CHATS_CHANGED } from "./agent-sync.ts";

type Device = { id: string; name: string };

const device = (): Device => ({
  id: deviceId(),
  name: platform().deviceName ?? "This computer",
});

/** While a turn streams, the account's other devices have it this often. */
const STREAMING_PUSH_MS = 300;

function turnsOf(chat: string): ChatTurn[] {
  return agentDb()
    .prepare(
      "SELECT value FROM agent_entries WHERE chat = ? AND value IS NOT NULL ORDER BY position, key",
    )
    .all(chat)
    .map((row) => (JSON.parse(String(row.value)) as TurnRecord).turn);
}

/** Each with when its last message came, read in SQL: a turn can be large, and only its time is needed. */
export async function listChats(): Promise<{ chats: ChatListing[]; device: Device }> {
  if (!getOtterUser()) return { chats: [], device: device() };
  const chats = agentDb()
    .prepare(
      `SELECT c.value, (
         SELECT coalesce(json_extract(t.value, '$.turn.finishedAt'), json_extract(t.value, '$.turn.startedAt'))
         FROM agent_entries t WHERE t.chat = substr(c.key, 6) AND t.value IS NOT NULL
         ORDER BY t.position DESC, t.key DESC LIMIT 1
       ) AS last
       FROM agent_entries c
       WHERE c.key >= 'chat/' AND c.key < 'chat0' AND c.value IS NOT NULL ORDER BY c.updated DESC`,
    )
    .all()
    .map((row) => ({
      ...(JSON.parse(String(row.value)) as ChatRecord),
      ...(row.last != null && { lastMessageAt: Number(row.last) }),
    }));
  return { chats, device: device() };
}

export async function getChat(id: string): Promise<Chat | null> {
  if (!getOtterUser()) return null;
  const chat = entry<ChatRecord>(chatKey(id));
  return chat ? { ...chat, turns: turnsOf(id) } : null;
}

const SEARCH_LIMIT = 50;

/** Chats with a message holding every word of `query`, best first, each with its best message. */
export async function searchChats(query: string): Promise<ChatMessageMatch[]> {
  const tokens = messageTokens(query);
  if (tokens.length === 0 || !getOtterUser()) return [];
  const rows = agentDb()
    .prepare(
      `SELECT t.chat, t.key, t.role, t.text FROM agent_entries t
       JOIN agent_entries c ON c.key = 'chat/' || t.chat AND c.value IS NOT NULL
       WHERE t.chat IS NOT NULL AND t.value IS NOT NULL
       ORDER BY c.updated DESC, t.position DESC`,
    )
    .all();
  const best = new Map<string, ChatMessageMatch & { quality: number; offset: number }>();
  for (const row of rows) {
    const text = String(row.text);
    const match = matchMessage(text, tokens);
    const id = String(row.chat);
    if (!match || match.quality <= (best.get(id)?.quality ?? 0)) continue;
    best.set(id, {
      id,
      turnId: String(row.key).split("/").at(-1)!,
      role: row.role as ChatTurn["role"],
      snippet: messageSnippet(text, match.offset),
      ...match,
    });
  }
  return [...best.values()]
    .sort((a, b) => b.quality - a.quality)
    .slice(0, SEARCH_LIMIT)
    .map(({ quality: _quality, offset: _offset, ...match }) => match);
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** A Claude or Codex chat is the device's that started it. */
export async function saveChat({
  chat,
  turnIds,
  turns,
  removed: taken,
  settled,
}: ChatSave): Promise<void> {
  if (!getOtterUser()) return;
  const before = entry<ChatRecord>(chatKey(chat.id));
  if (before === null) return;
  const kind = (await getProviderSettings()).agents.find((a) => a.id === chat.provider)?.kind;
  const local = kind !== undefined && LOCAL_AGENT_KINDS.includes(kind);
  const next: ChatRecord = { ...chat, device: chat.device ?? (local ? device() : null) };
  const fields = before
    ? Object.fromEntries(
        Object.entries(next).filter(
          ([key, value]) => !same(before[key as keyof ChatRecord], value),
        ),
      )
    : next;
  const stored = before ? turnsOf(chat.id).map((t) => t.id) : [];
  const order = new Set(turnIds);
  const gone = new Set(taken);
  const removed = stored.filter((id) => gone.has(id) && !order.has(id));
  const reordered = stored.length !== turnIds.length || stored.some((id, i) => id !== turnIds[i]);
  await mutate(
    [
      ...(Object.keys(fields).length > 0
        ? [{ op: "chat.set" as const, chat: { ...fields, id: chat.id } }]
        : []),
      ...(turns.length > 0 || reordered
        ? [
            {
              op: "turns" as const,
              chat: chat.id,
              put: turns,
              order: turnIds,
              ...(removed.length > 0 && { removed }),
            },
          ]
        : []),
    ],
    settled ? 100 : STREAMING_PUSH_MS,
  );
}

/** The run a turn is of: an agent's own run (`a-run:<id>`) and the reply that started it (`a-<id>`) are one. */
const runOf = (turn: ChatTurn) =>
  turn.role === "assistant" ? turn.id.replace(/^a-/, "").replace(/^run:/, "") : null;

/** How far along a turn is: finished first, then the more it shows. */
const progress = (turn: ChatTurn) => [
  turn.finishedAt === undefined ? 0 : 1,
  turn.items?.length ?? 0,
  turn.text.length,
];
const further = (a: ChatTurn, b: ChatTurn) => {
  const [x, y] = [progress(a), progress(b)];
  const i = x.findIndex((n, j) => n !== y[j]);
  return i >= 0 && x[i] > y[i];
};

/**
 * Moves a chat made for a session that had none here (a derived chat) into that session's chat
 * (`into`): what `from` holds that `into` doesn't (by turn, or by the run an agent's turn is of)
 * goes after `into`'s turns, and a run `from` has further along takes the place of `into`'s,
 * under `into`'s id; then `from` goes, in one write, so neither is lost if it fails. Its turns
 * another device wrote that this one hasn't heard of yet go into `into` too, on the relay.
 * Read and written in one go, it keeps whatever `into` has by then. Null when `from` is gone.
 */
export async function adoptChat(fromId: string, intoId: string): Promise<Chat | null> {
  if (!getOtterUser()) throw new Error("Not signed in.");
  const into = entry<ChatRecord>(chatKey(intoId));
  if (!into) throw new Error(`No chat ${intoId} to move ${fromId} into.`);
  const from = entry<ChatRecord>(chatKey(fromId));
  const kept = turnsOf(intoId);
  if (!from) return { ...into, turns: kept };
  const ids = new Set(kept.map((t) => t.id));
  const runs = new Map<string, string>();
  for (const t of kept) {
    const run = runOf(t);
    if (run !== null) runs.set(run, t.id);
  }
  const merged = new Map<string, ChatTurn>();
  const moved = turnsOf(fromId);
  const added = moved.filter((turn) => {
    const run = runOf(turn);
    const same = run === null ? undefined : runs.get(run);
    if (same !== undefined) {
      const current = merged.get(same) ?? kept.find((t) => t.id === same)!;
      if (turn.id !== same && further(turn, current)) merged.set(same, { ...turn, id: same });
      return false;
    }
    if (ids.has(turn.id)) return false;
    ids.add(turn.id);
    if (run !== null) runs.set(run, turn.id);
    return true;
  });
  const updatedAt = Math.max(into.updatedAt, from.updatedAt);
  const turns = [...kept.map((t) => merged.get(t.id) ?? t), ...added];
  const put = [...merged.values(), ...added];
  await mutate(
    [
      ...(updatedAt !== into.updatedAt
        ? [{ op: "chat.set" as const, chat: { id: intoId, updatedAt } }]
        : []),
      ...(put.length > 0
        ? [{ op: "turns" as const, chat: intoId, put, order: turns.map((t) => t.id) }]
        : []),
      {
        op: "chat.delete" as const,
        id: fromId,
        into: { chat: intoId, known: moved.map((t) => t.id) },
      },
    ],
    100,
  );
  return { ...into, updatedAt, turns };
}

export async function deleteChat(id: string): Promise<void> {
  if (!getOtterUser()) return;
  await mutate([{ op: "chat.delete", id }], 0);
}

/** Chats from before agents had ids name their kind ("openclaw"): they run on the account's agent of that kind. */
export async function relinkChats(): Promise<void> {
  if (!getOtterUser()) return;
  const { agents } = await getProviderSettings();
  const ofKind = new Map<string, string>();
  for (const agent of agents) if (!ofKind.has(agent.kind)) ofKind.set(agent.kind, agent.id);
  const { chats } = await listChats();
  await mutate(
    chats.flatMap((chat) => {
      const provider = ofKind.get(chat.provider);
      return provider ? [{ op: "chat.set" as const, chat: { id: chat.id, provider } }] : [];
    }),
  );
}

onSynced(
  () =>
    void relinkChats().catch((err: unknown) =>
      logger.failure("chats", "Couldn't move old chats to their agent", err),
    ),
);
