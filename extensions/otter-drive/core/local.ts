import { platform, sha256Hex, utf8Decode, utf8Encode } from "@otter/core/extension-kit";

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

const documentPath = async (id: string, version: number) =>
  `${DOCUMENTS}/${await sha256Hex(`${id}\n${version}`)}.json`;

export async function savedDocument<T>(id: string, version: number): Promise<T | null> {
  return readJson(await documentPath(id, version));
}

export function saveDocument(id: string, version: number, preview: unknown): void {
  void (async () => {
    const bytes = utf8Encode(JSON.stringify(preview));
    if (bytes.length > MAX_DOCUMENT) return;
    await platform().files.write(await documentPath(id, version), bytes);
    await prune(DOCUMENTS);
  })().catch(() => {});
}

const fileName = (id: string, version: number) => sha256Hex(`${id}\n${version}`);

/** A version's file kept whole, for the app to draw from where it is (an image, a PDF). */
export async function keptFile(id: string, version: number): Promise<string | null> {
  const name = `${await fileName(id, version)}.`;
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
  id: string,
  version: number,
  extension: string,
  bytes: Uint8Array,
): Promise<string> {
  const path = `${FILES}/${await fileName(id, version)}.${extension}`;
  await platform().files.write(path, bytes);
  void prune(FILES).catch(() => {});
  return path;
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
  for (const dir of [LISTS, DOCUMENTS, FILES])
    for (const f of await platform()
      .files.list(dir)
      .catch(() => []))
      await platform()
        .files.remove(`${dir}/${f.name}`)
        .catch(() => {});
}
