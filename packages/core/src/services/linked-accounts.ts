// The account's mailboxes are records in its store (agent-sync.ts): added, changed and removed
// here as mutations, and followed once the copy has caught up. Apart from them, the relay links
// each mailbox, with proof of its sign-in, for what it does itself (push, notifications).

import { ACCOUNT_SERVICES, type ImapSettings, type ResourceKind } from "@otter/contracts";
import { mailboxKey, type MailboxFields, type MailboxRecord } from "@otter/contracts/agent-sync";
import type { ListAccountsResponse, PutAccountRequest } from "@otter/contracts/relay";

import { logger } from "../logger.ts";
import { broadcast } from "../ipc.ts";
import { runs } from "../modules.ts";
import * as accountStore from "./account-store.ts";
import { keepsSendAsOnDevice, keepsSignatureOnDevice } from "./account-store.ts";
import { platform } from "../platform.ts";
import { isSignedIn } from "../providers/index.ts";
import * as mailStore from "./mail-store.ts";
import { entries, entry, mutate } from "./agent-sync.ts";
import { getImapPassword, setAsideImapPassword } from "./imap-passwords.ts";
import { getOtterUser, relayRequest, RelayError } from "./otter-account.ts";
import type { MailAccount } from "../types.ts";

const key = (email: string) => email.toLowerCase();

/** The mailbox as the account has it: undefined if never added, null once removed. */
export function recordOf(email: string): MailboxRecord | null | undefined {
  return entry<MailboxRecord>(mailboxKey(email));
}

/** What every device of the account knows of the mailbox. */
export function shared(account: MailAccount): MailboxFields {
  const fields: MailboxFields = {
    provider: account.provider ?? "gmail",
    imap: account.imap,
    // Every service named, unlike the account's absent: a record without any is from before.
    services: account.services ?? [...ACCOUNT_SERVICES],
    name: account.name,
    // Outlook's photo is a data URL, only this device's to read.
    picture: account.picture?.startsWith("data:") ? undefined : account.picture,
    displayName: account.displayName,
    color: account.color,
    customPicture: account.customPicture,
    aliasPictures: account.aliasPictures,
    ...(keepsSignatureOnDevice(account) && { signature: account.signature }),
    ...(keepsSendAsOnDevice(account) && {
      sendAs: account.sendAs,
      aliasMailboxes: account.aliasMailboxes,
    }),
  };
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined),
  ) as MailboxFields;
}

/** The record's grant as the account keeps it: absent for every service. */
const grantOf = (record: MailboxRecord): ResourceKind[] | undefined =>
  record.services && ACCOUNT_SERVICES.every((s) => record.services!.includes(s))
    ? undefined
    : record.services;

export function accountFromRecord(record: MailboxRecord): MailAccount {
  const { addedAt: _, provider, name, services: __, ...fields } = record;
  const services = grantOf(record);
  return {
    ...fields,
    id: key(record.email),
    name: name ?? record.email,
    ...(provider !== "gmail" && { provider }),
    ...(services && { services }),
  };
}

const sameServers = (a: ImapSettings, b: ImapSettings) =>
  a.imap.host.toLowerCase() === b.imap.host.toLowerCase() &&
  a.smtp.host.toLowerCase() === b.smtp.host.toLowerCase();

/** `here` with what the account has of it, but what this device's own sign-in keeps current. */
export function followed(here: MailAccount, record: MailboxRecord, signedIn: boolean): MailAccount {
  const next: MailAccount = { ...here };
  const take = <K extends keyof MailAccount>(field: K, value: MailAccount[K] | undefined) => {
    if (value === undefined) delete next[field];
    else next[field] = value;
  };
  take("displayName", record.displayName);
  take("color", record.color);
  take("customPicture", record.customPicture);
  take("aliasPictures", record.aliasPictures);
  // A signed-in Gmail or Outlook account reads its name and picture from Google or Microsoft.
  if (!signedIn || here.imap) {
    if (record.name) next.name = record.name;
    if (record.picture) next.picture = record.picture;
  }
  if (keepsSignatureOnDevice(here)) take("signature", record.signature);
  if (keepsSendAsOnDevice(here)) {
    take("sendAs", record.sendAs);
    take("aliasMailboxes", record.aliasMailboxes);
  }
  if (!signedIn) take("services", grantOf(record));
  return next;
}

const LINKED_KEY = "otter:linkedAccounts";

/** The mailboxes the relay has linked, as last heard. */
export function linkedAccountIds(): Set<string> {
  try {
    return new Set(JSON.parse(mailStore.getKv(LINKED_KEY) || "[]") as string[]);
  } catch {
    return new Set();
  }
}

function writeLinked(emails: Iterable<string>): void {
  mailStore.setKv(LINKED_KEY, JSON.stringify([...new Set([...emails].map(key))]));
}

export function forgetLinked(): void {
  mailStore.setKv(LINKED_KEY, "");
}

const PROVIDERS = "?providers=gmail,imap,outlook";
const accountRoute = (email: string) =>
  `/v1/accounts/${encodeURIComponent(key(email))}${PROVIDERS}`;

/**
 * What links an account: Gmail proves the sign-in with a Google ID token,
 * Outlook with a Microsoft one; IMAP sends its server settings (never the
 * password).
 */
export async function linkRequest(
  account: MailAccount,
  idToken: (accountId: string) => Promise<string>,
): Promise<PutAccountRequest> {
  if (account.provider === "imap") return { provider: "imap", imap: account.imap };
  if (account.provider === "outlook")
    return { provider: "outlook", idToken: await idToken(account.id) };
  return { idToken: await idToken(account.id) };
}

async function link(account: MailAccount): Promise<void> {
  const body = await linkRequest(account, (id) => {
    const auth = account.provider === "outlook" ? platform().microsoft : platform().google;
    if (!auth) throw new Error("This app can't sign in to Outlook.");
    return auth.getIdToken(id);
  });
  await relayRequest("PUT", accountRoute(account.email), body);
}

/** Signed in to here, with or without an Otter account: the account has it once one signs in. */
export async function accountAdded(account: MailAccount): Promise<void> {
  const email = key(account.email);
  await mutate([
    { op: "mailbox.add", mailbox: { ...shared(account), email, addedAt: Date.now() } },
  ]);
  if (!getOtterUser()) return;
  try {
    await link(account);
    writeLinked([...linkedAccountIds(), account.email]);
  } catch (err) {
    logger.failure("linked-accounts", `Couldn't link ${account.email}`, err);
  }
}

export async function accountRemoved(email: string): Promise<void> {
  await mutate([{ op: "mailbox.remove", email: key(email) }]);
  if (!getOtterUser()) return;
  try {
    await relayRequest("DELETE", accountRoute(email));
    const linked = linkedAccountIds();
    linked.delete(key(email));
    writeLinked(linked);
  } catch (err) {
    logger.failure("linked-accounts", `Couldn't unlink ${email}`, err);
  }
}

export function accountEdited(
  account: MailAccount,
  fields: (keyof MailboxFields)[],
): Promise<void> {
  const all = shared(account);
  return mutate([
    {
      op: "mailbox.set",
      email: key(account.email),
      fields: Object.fromEntries(fields.map((field) => [field, all[field] ?? null])),
    },
  ]);
}

/**
 * Links the mailboxes signed in to here that the relay doesn't have yet (added before the Otter
 * account, or a link that failed), and unlinks those the account removed.
 */
export async function linkMailboxes(): Promise<void> {
  if (!getOtterUser()) return;
  const { accounts } = await relayRequest<ListAccountsResponse>("GET", `/v1/accounts${PROVIDERS}`);
  const linked = new Set(accounts.map((account) => key(account.email)));
  for (const account of await accountStore.listAccounts()) {
    if (linked.has(key(account.email)) || !isSignedIn(account)) continue;
    if (recordOf(account.email) === null) continue;
    try {
      await link(account);
      linked.add(key(account.email));
    } catch (err) {
      if (err instanceof RelayError && err.status === 401) throw err;
      logger.failure("linked-accounts", `Couldn't link ${account.email}`, err);
    }
  }
  for (const email of linked) {
    if (recordOf(email) !== null) continue;
    await relayRequest("DELETE", accountRoute(email));
    linked.delete(email);
  }
  writeLinked(linked);
}

let following: Promise<void> = Promise.resolve();

/**
 * Makes this device's mailboxes the account's: adds those added elsewhere (signed out here),
 * removes those removed, takes their changes, and gives the account those only this device has.
 */
export function followMailboxes(removeLocal: (accountId: string) => Promise<void>): Promise<void> {
  following = following
    .then(async () => {
      if (!getOtterUser() || !runs("mail")) return;
      const accounts = await accountStore.listAccounts();
      const here = new Set(accounts.map((account) => key(account.email)));
      let changed = false;
      const records = entries<MailboxRecord>("mailbox/")
        .map(({ value }) => value)
        .sort((a, b) => a.addedAt - b.addedAt);
      for (const record of records) {
        if (here.has(key(record.email)) || (record.provider === "imap" && !record.imap)) continue;
        await accountStore.addAccount(accountFromRecord(record));
        changed = true;
      }
      const missing: MailAccount[] = [];
      const granted: MailAccount[] = [];
      for (const account of accounts) {
        const record = recordOf(account.email);
        const signedIn = isSignedIn(account);
        if (record === null) {
          await removeLocal(account.id);
          changed = true;
          continue;
        }
        if (record === undefined) {
          if (signedIn) missing.push(account);
          continue;
        }
        // Records from before grants were synced say every service: a sign-in here knows better.
        if (signedIn && account.services && !record.services) granted.push(account);
        if (signedIn && account.imap && record.imap && !sameServers(account.imap, record.imap)) {
          const password = getImapPassword(account.id);
          if (password)
            setAsideImapPassword(
              account.id,
              password,
              "the Otter account lists other servers for it",
            );
        }
        if (await accountStore.editAccount(account.id, (a) => followed(a, record, signedIn)))
          changed = true;
      }
      if (changed) broadcast("gmail:accounts-changed");
      for (const account of missing) await accountAdded(account);
      // Only while the account still has no grant for it: a sign-in elsewhere since knows better.
      await mutate(
        granted.map((account) => ({
          op: "mailbox.set",
          email: key(account.email),
          fields: { services: account.services },
          missing: true,
        })),
      );
    })
    .catch((err: unknown) =>
      logger.failure("linked-accounts", "Couldn't follow the account's mailboxes", err),
    );
  return following;
}
