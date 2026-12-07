/**
 * account-store.ts
 *
 * Persists non-sensitive MailAccount metadata to accounts.json. Tokens are
 * never stored here; the platform's Google sign-in keeps them.
 */

import {
  ACCOUNT_SERVICES,
  parseServices,
  type AliasMailbox,
  type MailProviderKind,
  type ResourceKind,
} from "@otter/contracts";
import type { AliasPictures } from "@otter/contracts/relay";

import { readJson, writeJson } from "../json-file.ts";
import { platform, type Platform } from "../platform.ts";
import type { MailAccount } from "../types.ts";

/** Each account's provider (and IMAP server) as last read or written, for lookups by id that can't wait. */
const providerKinds = new Map<string, MailProviderKind>();
const imapHosts = new Map<string, string>();
const grantedServices = new Map<string, ResourceKind[]>();

function rememberProviders(accounts: MailAccount[]): MailAccount[] {
  for (const account of accounts) {
    providerKinds.set(account.id, account.provider ?? "gmail");
    if (account.imap) imapHosts.set(account.id, account.imap.imap.host);
    if (account.services) grantedServices.set(account.id, account.services);
    else grantedServices.delete(account.id);
  }
  return accounts;
}

/** Whether the account's sign-in was granted `service` (accounts that never chose: every one). */
export function grantsService(account: MailAccount | string, service: ResourceKind): boolean {
  const services = typeof account === "string" ? grantedServices.get(account) : account.services;
  return !services || services.includes(service);
}

/** Accounts whose sign-in has no mail: never synced or asked for mail, as a mailbox turned off. */
export const maillessAccounts = (): string[] =>
  [...grantedServices].filter(([, services]) => !services.includes("mail")).map(([id]) => id);

export function providerKindOf(accountId: string): MailProviderKind {
  return providerKinds.get(accountId) ?? "gmail";
}

/** `mail:mailboxes` lists alias mailboxes' ids too. */
export function isAccountId(id: string): boolean {
  return providerKinds.has(id);
}

export function imapHostOf(accountId: string): string | null {
  return imapHosts.get(accountId) ?? null;
}

/**
 * Whether the account's signature lives on the device (synced as a
 * preference) rather than on the server: Gmail keeps its own; Graph doesn't
 * expose Outlook's, and IMAP has none.
 */
export function keepsSignatureOnDevice(account: MailAccount): boolean {
  return (account.provider ?? "gmail") !== "gmail";
}

export function keepsSendAsOnDevice(account: MailAccount): boolean {
  return account.provider === "imap";
}

const accountsCache = new WeakMap<Platform, MailAccount[]>();

async function readAccounts(): Promise<MailAccount[]> {
  const p = platform();
  const cached = accountsCache.get(p);
  if (cached) return cached;
  const loaded = rememberProviders((await readJson<MailAccount[]>("accounts.json")) ?? []);
  accountsCache.set(p, loaded);
  return loaded;
}

async function writeAccounts(accounts: MailAccount[]): Promise<void> {
  const remembered = rememberProviders(accounts);
  accountsCache.set(platform(), remembered);
  await writeJson("accounts.json", remembered);
}

let changing: Promise<unknown> = Promise.resolve();

/**
 * Reads, edits and writes accounts.json, one change at a time: two at once
 * (signatures and profiles refresh together at start) would each write over
 * the other's.
 */
function change<T>(edit: (accounts: MailAccount[]) => T): Promise<T> {
  const changed = changing.then(async () => {
    const accounts = [...(await readAccounts())];
    const result = edit(accounts);
    await writeAccounts(accounts);
    return result;
  });
  changing = changed.catch(() => {});
  return changed;
}

export async function listAccounts(): Promise<MailAccount[]> {
  return readAccounts();
}

export async function addAccount(account: MailAccount): Promise<void> {
  await change((accounts) => {
    const exists = accounts.findIndex((a) => a.id === account.id);
    if (exists >= 0) {
      accounts[exists] = account;
    } else {
      accounts.push(account);
    }
  });
}

export async function removeAccount(accountId: string): Promise<void> {
  await change((accounts) => {
    const index = accounts.findIndex((a) => a.id === accountId);
    if (index >= 0) accounts.splice(index, 1);
  });
}

/** Rewrites the account as `edit` makes it, in its turn; whether that changed it. */
export async function editAccount(
  accountId: string,
  edit: (account: MailAccount) => MailAccount,
): Promise<boolean> {
  const current = await getAccount(accountId);
  if (!current || JSON.stringify(edit(current)) === JSON.stringify(current)) return false;
  return change((accounts) => {
    const index = accounts.findIndex((a) => a.id === accountId);
    if (index < 0) return false;
    const next = edit(accounts[index]);
    if (JSON.stringify(next) === JSON.stringify(accounts[index])) return false;
    accounts[index] = next;
    return true;
  });
}

export async function getAccount(accountId: string): Promise<MailAccount | null> {
  const accounts = await readAccounts();
  return accounts.find((a) => a.id === accountId) ?? null;
}

/**
 * What a sign-in asks for: the services chosen, with those the account (signing in again)
 * already has, so allowing one never drops another. None chosen: what it has. Undefined: all.
 */
export async function servicesToAsk(
  email: string | undefined,
  chosen: unknown,
): Promise<ResourceKind[] | undefined> {
  const existing = email ? await getAccount(email.toLowerCase()) : null;
  const asked = parseServices(chosen);
  if (!asked) return existing?.services;
  if (existing && !existing.services) return undefined;
  const services = ACCOUNT_SERVICES.filter(
    (s) => asked.includes(s) || existing?.services?.includes(s),
  );
  return services.length === ACCOUNT_SERVICES.length ? undefined : services;
}

/**
 * Records what the account's new sign-in was granted: what its consent said (`granted`), else
 * what it asked for. Every service is stored as none chosen.
 */
export async function setGrantedServices(
  accountId: string,
  asked: ResourceKind[] | undefined,
  granted?: ResourceKind[],
): Promise<MailAccount> {
  const services = granted ?? asked;
  const all = !services || ACCOUNT_SERVICES.every((s) => services.includes(s));
  return change((accounts) => {
    const index = accounts.findIndex((a) => a.id === accountId);
    if (index < 0) throw new Error(`Account not found: ${accountId}`);
    const account: MailAccount = { ...accounts[index], services };
    if (all) delete account.services;
    accounts[index] = account;
    return account;
  });
}

export async function updateAccount(
  accountId: string,
  patch: {
    name?: string;
    picture?: string;
    displayName?: string;
    color?: string;
    customPicture?: string;
    signature?: string;
    signatureInGmail?: boolean;
    sendAs?: string[];
    aliasMailboxes?: AliasMailbox[];
    aliasPictures?: AliasPictures;
  },
): Promise<MailAccount> {
  return change((accounts) => {
    const index = accounts.findIndex((a) => a.id === accountId);
    if (index < 0) {
      throw new Error(`Account not found: ${accountId}`);
    }
    const current = accounts[index];
    const updated: MailAccount = {
      ...current,
      name: patch.name || current.name,
      picture: patch.picture !== undefined ? patch.picture || undefined : current.picture,
      displayName:
        patch.displayName !== undefined ? patch.displayName || undefined : current.displayName,
      color: patch.color !== undefined ? patch.color || undefined : current.color,
      customPicture:
        patch.customPicture !== undefined
          ? patch.customPicture || undefined
          : current.customPicture,
      signature: patch.signature !== undefined ? patch.signature || undefined : current.signature,
      signatureInGmail: patch.signatureInGmail ?? current.signatureInGmail,
      sendAs: patch.sendAs !== undefined ? patch.sendAs : current.sendAs,
      aliasMailboxes:
        patch.aliasMailboxes !== undefined
          ? patch.aliasMailboxes.length > 0
            ? patch.aliasMailboxes
            : undefined
          : current.aliasMailboxes,
      aliasPictures:
        patch.aliasPictures !== undefined
          ? Object.keys(patch.aliasPictures).length > 0
            ? patch.aliasPictures
            : undefined
          : current.aliasPictures,
    };
    accounts[index] = updated;
    return updated;
  });
}
