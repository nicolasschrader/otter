import { BROWSER_SPACE, CALENDAR_SPACE, CHATS_SPACE } from "@otter/client/places";
import { workspaceOf } from "../extensions/workspaces";
import type { AliasMailboxEntry } from "@otter/client/mail/alias-mailboxes";
import type { CustomMailbox, CustomMember } from "@otter/client/mail/custom-mailboxes";
import type { MailAccount } from "@otter/client/mail/types";
import type { MailboxTab } from "../mailboxes";

export const NEW_CHAT = "new";

export type Space =
  | { kind: "mailbox"; id: string; account: MailAccount }
  | { kind: "alias"; id: string; account: MailAccount; alias: AliasMailboxEntry }
  | { kind: "custom"; id: string; custom: CustomMailbox; members: CustomMember[] }
  | { kind: "chats"; id: typeof CHATS_SPACE }
  | { kind: "calendar"; id: typeof CALENDAR_SPACE }
  | { kind: "browser"; id: typeof BROWSER_SPACE }
  | { kind: "workspace"; id: string; workspace: string };

export function spaceOf(
  id: string,
  {
    accounts,
    tabs = [],
    aliases = [],
  }: { accounts: MailAccount[]; tabs?: MailboxTab[]; aliases?: AliasMailboxEntry[] },
): Space | null {
  if (id === CHATS_SPACE) return { kind: "chats", id };
  if (id === CALENDAR_SPACE) return { kind: "calendar", id };
  if (id === BROWSER_SPACE) return { kind: "browser", id };
  const workspace = workspaceOf(id);
  if (workspace) return { kind: "workspace", id, workspace: workspace.id };
  const tab = tabs.find((t) => t.id === id);
  if (tab?.custom) return { kind: "custom", id, custom: tab.custom, members: tab.members };
  const account = accounts.find((a) => a.id === id);
  if (account) return { kind: "mailbox", id, account };
  const alias = aliases.find((a) => a.id === id);
  return alias ? { kind: "alias", id, account: alias.parent, alias } : null;
}

export function firstLabelOf(spaceId: string): string {
  if (spaceId === CHATS_SPACE) return NEW_CHAT;
  if (spaceId === CALENDAR_SPACE) return "week";
  if (spaceId === BROWSER_SPACE) return "home";
  const workspace = workspaceOf(spaceId);
  if (workspace) return workspace.home;
  return "INBOX";
}

/** A module's place in the rail; these strings are also the rail's saved order. */
export type AppMode = "mail" | "calendar" | "browser" | "agent" | `workspace:${string}`;

export function modeOf(spaceId: string | null): AppMode {
  if (spaceId === CALENDAR_SPACE) return "calendar";
  if (spaceId === BROWSER_SPACE) return "browser";
  if (spaceId === CHATS_SPACE) return "agent";
  const workspace = workspaceOf(spaceId);
  return workspace ? `workspace:${workspace.id}` : "mail";
}

export const spansMailboxes = (space: Space | null) =>
  space != null && space.kind !== "mailbox" && space.kind !== "alias";
