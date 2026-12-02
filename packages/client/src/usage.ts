import { useSyncExternalStore } from "react";

import { ipc, listen } from "./bridge.ts";
import { host } from "./host.ts";

/** How many of something, never the number itself. */
export type Bucket = "0" | "1" | "2-3" | "4+";

export function bucket(count: number): Bucket {
  return count <= 0 ? "0" : count === 1 ? "1" : count <= 3 ? "2-3" : "4+";
}

/** Every event Otter sends and what each may say (docs/analytics.md). Nothing else leaves. */
export type UsageEvents = {
  app_opened: {
    gmail?: Bucket;
    outlook?: Bucket;
    imap?: Bucket;
    custom_mailboxes?: Bucket;
    otter_account?: boolean;
    agent_kinds?: string[];
    mail_layout?: string;
    sidebar_mode?: string;
    plugins?: string[];
  };
  first_launch: {};
  mailbox_added: { provider: "gmail" | "outlook" | "imap" };
  first_sync_done: {};
  first_conversation_opened: {};
  agent_added: { agent_kind: string };
  setup_finished: {};
  search: {};
  compose_opened: {};
  reply_opened: { kind: "reply" | "reply_all" | "forward" };
  message_sent: {};
  send_scheduled: {};
  undo: {};
  snooze: {};
  command_palette_opened: {};
  command_run: { command: string };
  browser_opened: {};
  calendar_opened: {};
  event_created: {};
  agent_turn_started: { agent_kind: string };
  scheduled_task_created: {};
  alias_mailbox_created: {};
  custom_mailbox_created: {};
  setting_changed: { setting: string; value: string | boolean };
};

export type UsageEvent = keyof UsageEvents;
type Value = string | boolean | string[];
export type UsageProperties = Record<string, Value>;

const ALLOWED: { [E in UsageEvent]: readonly (keyof UsageEvents[E])[] } = {
  app_opened: [
    "gmail",
    "outlook",
    "imap",
    "custom_mailboxes",
    "otter_account",
    "agent_kinds",
    "mail_layout",
    "sidebar_mode",
    "plugins",
  ],
  first_launch: [],
  mailbox_added: ["provider"],
  first_sync_done: [],
  first_conversation_opened: [],
  agent_added: ["agent_kind"],
  setup_finished: [],
  search: [],
  compose_opened: [],
  reply_opened: ["kind"],
  message_sent: [],
  send_scheduled: [],
  undo: [],
  snooze: [],
  command_palette_opened: [],
  command_run: ["command"],
  browser_opened: [],
  calendar_opened: [],
  event_created: [],
  agent_turn_started: ["agent_kind"],
  scheduled_task_created: [],
  alias_mailbox_created: [],
  custom_mailbox_created: [],
  setting_changed: ["setting", "value"],
};

/** The heartbeat once a day; the setup funnel once per install (and per provider or kind). */
const ONCE: Partial<Record<UsageEvent, "day" | "ever">> = {
  app_opened: "day",
  first_launch: "ever",
  mailbox_added: "ever",
  first_sync_done: "ever",
  first_conversation_opened: "ever",
  agent_added: "ever",
  setup_finished: "ever",
};

/** What the app is, on every event: the transport's `app`. */
export type UsageApp = {
  app: "otter" | "mail" | "agents";
  platform: "mac" | "linux" | "web" | "ios";
  version: string;
  channel: "stable" | "nightly" | "development";
};

/** Settings whose changes are counted: enums and switches, never text, numbers or lists. */
const TRACKED_SETTINGS: ReadonlySet<string> = new Set([
  "notificationsMode",
  "agentNotificationsMode",
  "calendarReminders",
  "launchAtLogin",
  "dockBadgeEnabled",
  "autoTranslate",
  "errorReports",
  "otter:theme-source",
  "otter:reading-width",
  "otter:group-messages-by-day",
  "otter:full-width-rows",
  "otter:full-width-messages",
  "otter:mail-layout",
  "otter:open-messages-with-arrows",
  "gmail:advance-direction",
  "assistant:follow-up-behavior",
  "calendar:week-start",
  "calendar:show-weekends",
  "calendar:show-declined",
  "calendar:time-format",
  "calendar:meetings-by-default",
  "browser:solve-captchas",
]);

/**
 * Where events go, set by each app on its host (PostHog in a release build, the console in
 * development). It's asked only after the user said yes, so nothing loads or connects before.
 */
export type UsageTransport = {
  app: UsageApp;
  send(installId: string, event: UsageEvent, properties: UsageProperties): void;
  /** The user said no: drop what's queued and forget the install. */
  stop(): void;
};

/** A word, never text: no spaces, no `@` or `/`, so no address, name, path or URL fits. */
const ID = /^[\w.:+-]{1,48}$/;
const KEY = "otter:usage";
const MAX_HELD = 20;
/** A guard against a bug sending in a loop: no one uses Otter 300 times in a day. */
const MAX_PER_DAY = 300;

type Saved = { id: string; day?: string; once?: string[] };
type Pending = { event: UsageEvent; properties: UsageProperties };

/** The user's choice: undefined until core says it, null until they're asked. */
let choice: boolean | null | undefined;
let held: Pending[] = [];
let sent = { day: "", count: 0 };
let following = false;

const transport = (): UsageTransport | undefined => {
  try {
    return host().usage;
  } catch {
    return undefined;
  }
};

type Args<E extends UsageEvent> = {} extends UsageEvents[E]
  ? [properties?: UsageEvents[E]]
  : [properties: UsageEvents[E]];

/** Counts one use, if the user said yes. Only allowed properties with plain values are kept. */
export function track<E extends UsageEvent>(event: E, ...[properties]: Args<E>): void {
  if (!transport() || choice === false || choice === null) return;
  const pending = { event, properties: allowed(event, properties ?? {}) };
  if (choice === undefined) {
    if (held.length < MAX_HELD) held.push(pending);
    return;
  }
  send(pending);
}

/** A setting the user changed, when it's one of the counted ones. */
export function trackSetting(setting: string, value: unknown): void {
  if (!TRACKED_SETTINGS.has(setting)) return;
  const v = value === "true" ? true : value === "false" ? false : value;
  if (typeof v === "boolean" || typeof v === "string")
    track("setting_changed", { setting, value: v });
}

function allowed(event: UsageEvent, properties: object): UsageProperties {
  const keys = ALLOWED[event] as readonly string[];
  const out: UsageProperties = {};
  for (const [key, value] of Object.entries(properties)) {
    if (!keys.includes(key)) continue;
    if (typeof value === "boolean") out[key] = value;
    else if (typeof value === "string" && ID.test(value)) out[key] = value;
    else if (Array.isArray(value))
      out[key] = [...new Set(value.filter((v): v is string => typeof v === "string" && ID.test(v)))]
        .sort()
        .slice(0, 16);
  }
  return out;
}

function send({ event, properties }: Pending): void {
  // Best effort: counting never fails what was counted (a send core already took).
  try {
    const to = transport();
    const day = today();
    if (sent.day !== day) sent = { day, count: 0 };
    if (!to || sent.count >= MAX_PER_DAY) return;
    const saved = load() ?? { id: crypto.randomUUID() };
    const once = ONCE[event];
    if (once === "day") {
      if (saved.day === day) return;
      saved.day = day;
    } else if (once === "ever") {
      const key = [event, ...Object.values(properties).map(String)].join(":");
      if (saved.once?.includes(key)) return;
      saved.once = [...(saved.once ?? []), key];
    }
    host().storage.set(KEY, JSON.stringify(saved));
    sent.count += 1;
    to.send(saved.id, event, { ...to.app, ...properties });
  } catch {}
}

function load(): Saved | null {
  try {
    const saved = JSON.parse(host().storage.get(KEY) || "null") as Saved | null;
    return typeof saved?.id === "string" ? saved : null;
  } catch {
    return null;
  }
}

function today(): string {
  const now = new Date();
  return `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;
}

function follow(next: boolean | null): void {
  if (next === choice) return;
  const was = choice;
  choice = next;
  for (const listener of listeners) listener();
  const pending = held;
  held = [];
  if (next) {
    for (const p of pending) send(p);
    return;
  }
  if (load()) host().storage.set(KEY, "");
  if (was) transport()?.stop();
}

const listeners = new Set<() => void>();

/** The user's choice on this device: undefined while loading, null until they're asked. */
export function useUsageChoice(): boolean | null | undefined {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => choice,
  );
}

/**
 * The day's heartbeat: at launch, on a yes, and when the app comes back to the front, the first
 * of each day asks `collect` what this device has set up.
 */
export function startHeartbeat(collect: () => Promise<UsageEvents["app_opened"]>): void {
  let collecting = false;
  const beat = () => {
    if (choice !== true || collecting || load()?.day === today()) return;
    collecting = true;
    collect()
      .then((properties) => track("app_opened", properties))
      .catch(() => {})
      .finally(() => {
        collecting = false;
      });
  };
  listeners.add(beat);
  host().onFocusChange(beat);
  beat();
}

/** Follows the choice core keeps (settings' `usageAnalytics`, synced with the Otter account). */
export function startUsage(): void {
  if (following || !transport()) return;
  following = true;
  const settings = (value: unknown) =>
    follow((value as { usageAnalytics?: boolean | null } | null)?.usageAnalytics ?? null);
  ipc("settings:get").then(settings, () => {});
  listen("settings:changed", settings);
}

/** Yes or no, from setup, the prompt or Settings: it holds from now, before core echoes it. */
export async function chooseUsage(yes: boolean): Promise<void> {
  follow(yes);
  await ipc("settings:set", { usageAnalytics: yes });
}

/**
 * Rebuilds an SDK's event from what Otter allows, for its `before_send`: nothing the SDK adds
 * survives, and none of its own events (`$pageview`, `$autocapture`, `$exception`…) are sent.
 */
export function anonymousEvent<
  T extends {
    event: string;
    properties?: Record<string, unknown>;
    $set?: unknown;
    $set_once?: unknown;
  },
>(event: T, installId: string): T | null {
  if (!installId || !Object.hasOwn(ALLOWED, event.event)) return null;
  const { $set: _set, $set_once: _setOnce, ...rest } = event;
  const properties: Record<string, unknown> = {
    distinct_id: installId,
    $process_person_profile: false,
    $geoip_disable: true,
  };
  for (const key of SENT) {
    const value = event.properties?.[key];
    if (value !== undefined) properties[key] = value;
  }
  return { ...rest, properties } as T;
}

const SENT: ReadonlySet<string> = new Set([
  "token",
  "$lib",
  "$lib_version",
  "app",
  "platform",
  "version",
  "channel",
  ...Object.values(ALLOWED).flat(),
]);
