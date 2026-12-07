import { useSyncExternalStore } from "react";
import {
  getSyncedPreference,
  onSyncedPreferenceChange,
  setSyncedPreference,
} from "@otter/client/preferences";
import { parsePresets, serializePresets, type TriagePreset } from "@otter/client/mail/triage";

export type ThreadsLayout = "feed" | "focus";

const PRESETS = "threads:presets";
const LAYOUT = "threads:layout";

let raw: string | null | undefined;
let presets: TriagePreset[] = [];

export function threadPresets(): TriagePreset[] {
  const next = getSyncedPreference(PRESETS);
  if (next !== raw) {
    raw = next;
    presets = parsePresets(next);
  }
  return presets;
}

export const threadsLayout = (): ThreadsLayout =>
  getSyncedPreference(LAYOUT) === "feed" ? "feed" : "focus";

function subscribe(listener: () => void): () => void {
  return onSyncedPreferenceChange((key) => {
    if (key === PRESETS || key === LAYOUT) listener();
  });
}

export const useThreadPresets = () => useSyncExternalStore(subscribe, threadPresets);

export const useThreadsLayout = () => useSyncExternalStore(subscribe, threadsLayout);

export const setThreadsLayout = (layout: ThreadsLayout) => setSyncedPreference(LAYOUT, layout);

/** Adds the filter, or replaces the one with its id. */
export function saveThreadPreset(preset: TriagePreset): void {
  const list = threadPresets();
  const next = list.some((p) => p.id === preset.id)
    ? list.map((p) => (p.id === preset.id ? preset : p))
    : [...list, preset];
  setSyncedPreference(PRESETS, serializePresets(next));
}

export function deleteThreadPreset(id: string): void {
  setSyncedPreference(PRESETS, serializePresets(threadPresets().filter((p) => p.id !== id)));
}
