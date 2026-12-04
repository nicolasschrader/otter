import {
  getOtterUser,
  platform,
  sha256Hex,
  utf8Decode,
  utf8Encode,
} from "@otter/core/extension-kit";

const LISTS = "otter-drive/lists";
const DOCUMENTS = "otter-drive/documents";
const FILES = "otter-drive/files";
const MAX_DOCUMENT = 20 * 1024 * 1024;
const MAX_DOCUMENTS = 500 * 1024 * 1024;

async function readJson<T>(path: string): Promise<T | null> {
  try {
    const bytes = await platform().files.read(path);
    return bytes?.length ? (JSON.parse(utf8Decode(bytes)) as T) : null;
  } catch {
    return null;
  }
}

/** A list's file: by the Otter account too, so another account's never shows. */
const listPath = async (user: string, key: string) =>
  `${LISTS}/${await sha256Hex(`${user}\n${key}`)}.json`;

export async function savedList<T>(
  user: string,
  key: string,
): Promise<{ at: number; data: T } | null> {
  return readJson(await listPath(user, key));
}

export function saveList(user: string, key: string, data: unknown): void {
  void (async () => {
    await platform().files.write(
      await listPath(user, key),
      JSON.stringify({ at: Date.now(), data }),
    );
  })().catch(() => {});
}

/**
 * A version kept here, by the account and the folder it was opened in too: another account's is
 * never shown, and one is shown before Drive is asked only while its folder's drive is on.
 */
export type Kept = { user: string; folder: string | undefined; id: string; version: number };

const keyOf = (k: Kept) => sha256Hex(`${k.user}\n${k.folder ?? ""}\n${k.id}\n${k.version}`);

export async function savedDocument<T>(kept: Kept): Promise<T | null> {
  return readJson(`${DOCUMENTS}/${await keyOf(kept)}.json`);
}

/** Advanced each time what's kept is cleared: a write asked for before then is dropped. */
let generation = 0;
export const keeping = () => generation;

export function saveDocument(kept: Kept, preview: unknown, since: number): void {
  void (async () => {
    const bytes = utf8Encode(JSON.stringify(preview));
    if (bytes.length > MAX_DOCUMENT) return;
    await writeKept(kept, `${DOCUMENTS}/${await keyOf(kept)}.json`, bytes, since);
    await prune(DOCUMENTS);
  })().catch(() => {});
}

/** A version's file kept whole, for the app to draw from where it is (an image, a PDF). */
export async function keptFile(kept: Kept): Promise<string | null> {
  const name = `${await keyOf(kept)}.`;
  const found = (
    await platform()
      .files.list(FILES)
      .catch(() => [])
  )
    // A write's `.next` is a file not yet whole.
    .find((f) => f.name.startsWith(name) && !f.name.endsWith(".next"));
  return found ? `${FILES}/${found.name}` : null;
}

/** Kept by its extension too: the app's views know a file by it. */
export async function keepFile(
  kept: Kept,
  extension: string,
  bytes: Uint8Array,
  since: number,
): Promise<string> {
  const path = `${FILES}/${await keyOf(kept)}.${extension}`;
  await writeKept(kept, path, bytes, since);
  void prune(FILES).catch(() => {});
  return path;
}

/**
 * Signed out (or into another account) since it was asked for: it isn't kept, and what's there
 * (kept since, by a download asked for after) stays.
 */
async function writeKept(kept: Kept, path: string, bytes: Uint8Array, since: number) {
  const current = () => generation === since && getOtterUser()?.id === kept.user;
  if (current()) {
    await platform().files.write(path, bytes);
    if (current()) return;
    // Cleared while it was written.
    await platform().files.remove(path);
  }
  throw new Error("Sign in to Otter to use Otter Drive.");
}

async function prune(dir: string) {
  const files = await platform().files.list(dir);
  let total = files.reduce((sum, f) => sum + f.size, 0);
  if (total <= MAX_DOCUMENTS) return;
  files.sort((a, b) => a.modifiedAt - b.modifiedAt);
  for (const f of files) {
    if (total <= MAX_DOCUMENTS) break;
    await platform()
      .files.remove(`${dir}/${f.name}`)
      .catch(() => {});
    total -= f.size;
  }
}

export async function forgetAll(): Promise<void> {
  generation++;
  for (const dir of [LISTS, DOCUMENTS, FILES])
    for (const f of await platform()
      .files.list(dir)
      .catch(() => []))
      await platform()
        .files.remove(`${dir}/${f.name}`)
        .catch(() => {});
}
