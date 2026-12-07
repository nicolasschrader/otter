/**
 * What a user brings and this server must use for them (their Enable Banking application's
 * private key), at rest: AES-256-GCM under a key derived (HKDF) from `SECRETS_KEY`. `owner` is
 * the additional data: a sealed key copied into another workspace's ledger won't open.
 */

const encoder = new TextEncoder();
const VERSION = "v1";

async function key(secret: string | undefined): Promise<CryptoKey> {
  if (!secret) throw new Error("This server can't keep keys yet: it has no SECRETS_KEY.");
  const material = await crypto.subtle.importKey("raw", encoder.encode(secret), "HKDF", false, [
    "deriveKey",
  ]);
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: encoder.encode("otter-accounting"),
      info: encoder.encode("bank-application-v1"),
    },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

const toBase64 = (bytes: ArrayBuffer | Uint8Array) =>
  btoa(Array.from(new Uint8Array(bytes), (b) => String.fromCharCode(b)).join(""));
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

export async function seal(
  secret: string | undefined,
  owner: string,
  text: string,
): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encoder.encode(owner) },
    await key(secret),
    encoder.encode(text),
  );
  return `${VERSION}.${toBase64(iv)}.${toBase64(sealed)}`;
}

export async function open(
  secret: string | undefined,
  owner: string,
  sealed: string,
): Promise<string> {
  const [version, iv, body] = sealed.split(".");
  if (version !== VERSION || !iv || !body) throw new Error("That key can't be read.");
  const opened = await crypto.subtle
    .decrypt(
      { name: "AES-GCM", iv: fromBase64(iv), additionalData: encoder.encode(owner) },
      await key(secret),
      fromBase64(body),
    )
    .catch(() => {
      throw new Error("That key can't be read: bring your Enable Banking application again.");
    });
  return new TextDecoder().decode(opened);
}
