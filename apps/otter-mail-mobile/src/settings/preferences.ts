import {
  getSyncedPreference,
  onSyncedPreferenceChange,
  setSyncedPreference,
  type SyncedKey,
} from "@otter/client/preferences";
import { useSyncExternalStore } from "react";

export function usePreference(key: SyncedKey) {
  return useSyncExternalStore(onSyncedPreferenceChange, () => getSyncedPreference(key));
}

export type MailboxArrangement = { order: string[]; off: string[] };

export function useMailboxArrangement(): MailboxArrangement {
  const value = usePreference("mail:mailboxes");
  try {
    const saved = JSON.parse(value ?? "{}") as Partial<MailboxArrangement>;
    return {
      order: Array.isArray(saved?.order) ? saved.order : [],
      off: Array.isArray(saved?.off) ? saved.off : [],
    };
  } catch {
    return { order: [], off: [] };
  }
}

export function setMailboxArrangement(arrangement: MailboxArrangement) {
  setSyncedPreference("mail:mailboxes", JSON.stringify(arrangement));
}

const fullWidthKey = "otter:full-width-messages";

export function useFullWidthMessages() {
  return usePreference(fullWidthKey) === "true";
}

export function setFullWidthMessages(value: boolean) {
  setSyncedPreference(fullWidthKey, String(value));
}
