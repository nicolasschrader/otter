// Ported from T3 Code (github.com/pingdotgg/t3code at 055b44919e,
// apps/mobile/src/features/updates/app-updates.ts; MIT, see THIRD_PARTY_NOTICES.md).
import Constants from "expo-constants";
import * as Updates from "expo-updates";
// A namespace import would evaluate react-native's getters for native modules this app lacks.
import { Alert, AppState } from "react-native";
import { useRef, useState } from "react";

export type AppUpdateState =
  | "idle"
  | "checking"
  | "downloading"
  | "ready"
  | "restarting"
  | "current";

export type AppUpdateClient = {
  readonly isEnabled: boolean;
  readonly checkForUpdateAsync: () => Promise<{
    readonly isAvailable: boolean;
    readonly isRollBackToEmbedded: boolean;
  }>;
  readonly fetchUpdateAsync: () => Promise<{
    readonly isNew: boolean;
    readonly isRollBackToEmbedded: boolean;
  }>;
  readonly reloadAsync: () => Promise<void>;
};

export type AppUpdateEnvironment = {
  readonly confirmInstallNow: () => Promise<boolean>;
  readonly flushPendingWrites: () => Promise<void>;
  /** Asked again after the flush: still in the background, and nothing holds the restart. */
  readonly isSafeToRestartInBackground: () => Promise<boolean>;
  /** `includeCurrent`: already in the background counts. Off after a failure, so it can't retry in a loop. */
  readonly onNextBackground: (apply: () => void, includeCurrent: boolean) => void;
  readonly onForegroundStay: (apply: () => void) => void;
};

export type AppUpdateDeferral = { pendingInstall: boolean; installInProgress: boolean };

export function createAppUpdateDeferral(): AppUpdateDeferral {
  return { pendingInstall: false, installInProgress: false };
}

const appUpdateDeferral = createAppUpdateDeferral();

type AppUpdateCheckOptions = {
  readonly applyMode?: "background" | "immediate";
  readonly client?: AppUpdateClient;
  readonly deferral?: AppUpdateDeferral;
  readonly environment?: AppUpdateEnvironment;
  readonly onFailure?: (message: string) => void;
  readonly onStateChange?: (state: AppUpdateState) => void;
};

type InFlightCheck = {
  readonly failureListeners: Set<(message: string) => void>;
  readonly stateListeners: Set<(state: AppUpdateState) => void>;
  readonly progress: { failure?: string; state?: AppUpdateState };
  readonly promise: Promise<void>;
};

type Settled<A> = { ok: true; value: A } | { ok: false; error: unknown };

const HIDDEN_UPDATE_TAP_COUNT = 5;
const UNAVAILABLE_ERROR_CODES = new Set([
  "ERR_NOT_AVAILABLE_IN_DEV_CLIENT",
  "ERR_UPDATES_DISABLED",
]);
const FOREGROUND_RECHECK_AFTER_MS = 15 * 60 * 1000;
const INSTALL_PROMPT_AFTER_MS = 30 * 60 * 1000;

let inFlight: InFlightCheck | undefined;
const savers = new Set<() => unknown>();
const holds = new Set<() => boolean>();

/** Runs before an update restarts the app, which loses what's only in memory: save it here. */
export function beforeUpdateRestart(save: () => unknown): () => void {
  savers.add(save);
  return () => savers.delete(save);
}

/** While `busy` says so (a call), an update waits for the next time the app leaves to restart it. */
export function holdUpdateRestart(busy: () => boolean): () => void {
  holds.add(busy);
  return () => holds.delete(busy);
}

/** A development build's launcher says updates are enabled, but its update calls fail. */
function isAppUpdateCheckAvailable(client: Pick<AppUpdateClient, "isEnabled"> = Updates) {
  return client.isEnabled && !(typeof __DEV__ !== "undefined" && __DEV__);
}

function registerHiddenUpdateTap(count: number): { nextCount: number; shouldCheck: boolean } {
  const nextCount = count + 1;
  if (nextCount >= HIDDEN_UPDATE_TAP_COUNT) return { nextCount: 0, shouldCheck: true };
  return { nextCount, shouldCheck: false };
}

/** Checks for an update and downloads it; `immediate` restarts into it, else the app does when it next leaves. */
export async function runAppUpdateCheck(options: AppUpdateCheckOptions = {}): Promise<void> {
  const client = options.client ?? Updates;
  if (!isAppUpdateCheckAvailable(client)) return;

  if (inFlight) {
    await observe(inFlight, options);
    const deferral = options.deferral ?? appUpdateDeferral;
    if (options.applyMode === "immediate" && deferral.pendingInstall) {
      const environment = options.environment ?? defaultEnvironment;
      await installPending(client, environment, deferral, options);
    }
    return;
  }

  const failureListeners = new Set<(message: string) => void>();
  const stateListeners = new Set<(state: AppUpdateState) => void>();
  if (options.onFailure) failureListeners.add(options.onFailure);
  if (options.onStateChange) stateListeners.add(options.onStateChange);
  const progress: InFlightCheck["progress"] = {};
  let settle!: { resolve: () => void; reject: (error: unknown) => void };
  const promise = new Promise<void>((resolve, reject) => {
    settle = { resolve, reject };
  });
  const check: InFlightCheck = { failureListeners, stateListeners, progress, promise };
  // Published before a state listener can start another check from inside its callback.
  inFlight = check;

  perform(client, {
    ...options,
    // Copies: a listener that joins from inside one is replayed by `observe`, not called again here.
    onFailure: (message) => {
      progress.failure = message;
      for (const listener of Array.from(failureListeners)) listener(message);
    },
    onStateChange: (state) => {
      progress.state = state;
      for (const listener of Array.from(stateListeners)) listener(state);
    },
  }).then(settle.resolve, settle.reject);

  try {
    await promise;
  } finally {
    if (inFlight === check) inFlight = undefined;
  }
}

async function observe(check: InFlightCheck, options: AppUpdateCheckOptions): Promise<void> {
  const { onFailure, onStateChange } = options;
  if (onFailure) {
    check.failureListeners.add(onFailure);
    if (check.progress.failure) onFailure(check.progress.failure);
  }
  if (onStateChange) {
    check.stateListeners.add(onStateChange);
    if (check.progress.state) onStateChange(check.progress.state);
  }
  try {
    await check.promise;
  } finally {
    if (onFailure) check.failureListeners.delete(onFailure);
    if (onStateChange) check.stateListeners.delete(onStateChange);
  }
}

async function perform(client: AppUpdateClient, options: AppUpdateCheckOptions): Promise<void> {
  const setState = options.onStateChange ?? (() => {});
  const environment = options.environment ?? defaultEnvironment;
  const deferral = options.deferral ?? appUpdateDeferral;

  if (options.applyMode === "immediate" && deferral.pendingInstall) {
    await installPending(client, environment, deferral, options);
    return;
  }

  setState("checking");
  const check = await attempt(() => client.checkForUpdateAsync());
  if (!check.ok) {
    reportFailure(check.error, "Couldn't check for updates.", options.onFailure);
    setState("idle");
    return;
  }
  // A rollback says isAvailable: false and isRollBackToEmbedded: true: the update running goes all the same.
  if (!check.value.isAvailable && !check.value.isRollBackToEmbedded) {
    setState("current");
    return;
  }

  setState("downloading");
  const fetched = await attempt(() => client.fetchUpdateAsync());
  if (!fetched.ok) {
    reportFailure(fetched.error, "Couldn't download the update.", options.onFailure);
    setState("idle");
    return;
  }
  // isNew is always false for a rollback.
  if (!fetched.value.isNew && !fetched.value.isRollBackToEmbedded) {
    setState("current");
    return;
  }

  // A rollback too waits for the app to leave: it may be in the middle of something.
  if (options.applyMode === "immediate") {
    const outcome = await install(client, environment, deferral, options);
    if (outcome === "flush-failed") armDeferredInstall(client, environment, deferral);
    return;
  }

  setState("ready");
  armDeferredInstall(client, environment, deferral);
}

/** Saves what's in memory, then restarts into the update; not when the save fails, which would lose it. */
async function install(
  client: AppUpdateClient,
  environment: AppUpdateEnvironment,
  deferral: AppUpdateDeferral,
  options: AppUpdateCheckOptions,
): Promise<"installed" | "flush-failed" | "restart-failed"> {
  if (deferral.installInProgress) return "installed";
  deferral.installInProgress = true;
  const setState = options.onStateChange ?? (() => {});
  setState("restarting");
  const flushed = await attempt(() => environment.flushPendingWrites());
  if (!flushed.ok) {
    reportFailure(flushed.error, "Couldn't save before restarting.", options.onFailure);
    setState("ready");
    deferral.installInProgress = false;
    return "flush-failed";
  }
  const reloaded = await attempt(() => client.reloadAsync());
  if (!reloaded.ok) {
    reportFailure(reloaded.error, "Downloaded, but couldn't restart the app.", options.onFailure);
    setState("idle");
    deferral.installInProgress = false;
    return "restart-failed";
  }
  return "installed";
}

async function installPending(
  client: AppUpdateClient,
  environment: AppUpdateEnvironment,
  deferral: AppUpdateDeferral,
  options: AppUpdateCheckOptions,
): Promise<void> {
  const outcome = await install(client, environment, deferral, options);
  if (outcome === "restart-failed") deferral.pendingInstall = false;
}

function armDeferredInstall(
  client: AppUpdateClient,
  environment: AppUpdateEnvironment,
  deferral: AppUpdateDeferral,
): void {
  if (deferral.pendingInstall) return;
  deferral.pendingInstall = true;
  scheduleDeferredInstall(client, environment, deferral, true);
  environment.onForegroundStay(() => void promptDeferredInstall(client, environment, deferral));
}

async function promptDeferredInstall(
  client: AppUpdateClient,
  environment: AppUpdateEnvironment,
  deferral: AppUpdateDeferral,
): Promise<void> {
  if (!deferral.pendingInstall || deferral.installInProgress) return;
  const installNow = await attempt(() => environment.confirmInstallNow());
  if (!installNow.ok || !installNow.value) return;
  // Leaving the app while the alert was up may have installed it already.
  if (!deferral.pendingInstall || deferral.installInProgress) return;
  await installPending(client, environment, deferral, {});
}

function scheduleDeferredInstall(
  client: AppUpdateClient,
  environment: AppUpdateEnvironment,
  deferral: AppUpdateDeferral,
  includeCurrent: boolean,
): void {
  environment.onNextBackground(
    () => void applyDeferredInstall(client, environment, deferral),
    includeCurrent,
  );
}

async function applyDeferredInstall(
  client: AppUpdateClient,
  environment: AppUpdateEnvironment,
  deferral: AppUpdateDeferral,
): Promise<void> {
  if (!deferral.pendingInstall || deferral.installInProgress) return;
  deferral.installInProgress = true;
  const flushed = await attempt(() => environment.flushPendingWrites());
  const safe = await attempt(() => environment.isSafeToRestartInBackground());
  if (!flushed.ok || !safe.ok || !safe.value) {
    if (!flushed.ok) reportFailure(flushed.error, "Couldn't save before restarting.");
    deferral.installInProgress = false;
    // The next time the app leaves, not now: no retrying in a loop.
    scheduleDeferredInstall(client, environment, deferral, false);
    return;
  }
  const reloaded = await attempt(() => client.reloadAsync());
  if (!reloaded.ok) {
    reportFailure(reloaded.error, "Downloaded, but couldn't restart the app.");
    deferral.installInProgress = false;
    deferral.pendingInstall = false;
  }
}

const held = () => [...holds].some((busy) => busy());

async function confirmInstallNow(): Promise<boolean> {
  // Not in the middle of a call or a send: it installs when the app leaves.
  if (held()) return false;
  return new Promise((resolve) => {
    Alert.alert(
      "Update ready",
      "A new version is downloaded, and installs by itself the next time you leave the app. Install it now instead?",
      [
        { text: "Later", style: "cancel", onPress: () => resolve(false) },
        { text: "Install Now", onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    );
  });
}

async function flushPendingWrites(): Promise<void> {
  const results = await Promise.allSettled([...savers].map(async (save) => save()));
  const failed = results.find((result) => result.status === "rejected");
  if (failed) throw failed.reason;
}

async function isSafeToRestartInBackground(): Promise<boolean> {
  return !held() && AppState.currentState === "background";
}

function onNextBackground(apply: () => void, includeCurrent: boolean): void {
  const subscription = AppState.addEventListener("change", (state) => {
    if (state !== "background") return;
    subscription.remove();
    apply();
  });
  if (includeCurrent && AppState.currentState === "background") {
    subscription.remove();
    apply();
  }
}

/** iOS's brief inactive states (the app switcher) leave the timer running. */
function onForegroundStay(apply: () => void): void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = () => {
    timer ??= setTimeout(() => {
      subscription.remove();
      apply();
    }, INSTALL_PROMPT_AFTER_MS);
  };
  const disarm = () => {
    clearTimeout(timer);
    timer = undefined;
  };
  const subscription = AppState.addEventListener("change", (state) => {
    if (state === "active") arm();
    else if (state === "background") disarm();
  });
  if (AppState.currentState === "active") arm();
}

const defaultEnvironment: AppUpdateEnvironment = {
  confirmInstallNow,
  flushPendingWrites,
  isSafeToRestartInBackground,
  onNextBackground,
  onForegroundStay,
};

async function attempt<A>(run: () => Promise<A>): Promise<Settled<A>> {
  try {
    return { ok: true, value: await run() };
  } catch (error) {
    return { ok: false, error };
  }
}

function reportFailure(error: unknown, fallback: string, onFailure?: (message: string) => void) {
  if (isUnavailableError(error)) return;
  console.error(`App update: ${fallback}`, error);
  onFailure?.(error instanceof Error && error.message ? error.message : fallback);
}

function isUnavailableError(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("code" in error)) return false;
  return typeof error.code === "string" && UNAVAILABLE_ERROR_CODES.has(error.code);
}

/**
 * For the app's lifetime: a check at launch, and again on coming back after a while in the
 * background. An app launched in the background (a background refresh) checks once it's opened.
 */
export function installAppUpdateChecks(
  client: AppUpdateClient = Updates,
  deferral: AppUpdateDeferral = appUpdateDeferral,
): () => void {
  if (!isAppUpdateCheckAvailable(client)) return () => undefined;
  // 0: long ago, so opening the app checks.
  let backgroundedAt: number | null = AppState.currentState === "background" ? 0 : null;
  if (backgroundedAt === null) void runAppUpdateCheck({ client, deferral });
  const subscription = AppState.addEventListener("change", (state) => {
    if (state === "background") {
      backgroundedAt ??= Date.now();
      return;
    }
    if (state !== "active") return;
    const recheck =
      !deferral.pendingInstall &&
      backgroundedAt !== null &&
      Date.now() - backgroundedAt >= FOREGROUND_RECHECK_AFTER_MS;
    backgroundedAt = null;
    if (recheck) void runAppUpdateCheck({ client, deferral });
  });
  return () => subscription.remove();
}

/**
 * Settings' version row: the version, and when the app runs an update, when that was published.
 * Five taps check for an update and restart into it, saying how it goes in place of the version.
 */
export function useVersionRow(): { value: string; onPress?: () => void } {
  const [state, setState] = useState<AppUpdateState>("idle");
  const checking = useRef(false);
  const taps = useRef(0);
  const settled = useRef<ReturnType<typeof setTimeout>>(undefined);

  async function check() {
    if (checking.current) return;
    checking.current = true;
    clearTimeout(settled.current);
    try {
      await runAppUpdateCheck({
        applyMode: "immediate",
        onFailure: (message) => Alert.alert("Update failed", message),
        onStateChange: (next) => {
          setState(next);
          if (next === "current") settled.current = setTimeout(() => setState("idle"), 3000);
        },
      });
    } finally {
      checking.current = false;
    }
  }

  const status = STATUS[state];
  return {
    value: status ?? versionLabel(),
    onPress: isAppUpdateCheckAvailable()
      ? () => {
          if (checking.current) return;
          const tap = registerHiddenUpdateTap(taps.current);
          taps.current = tap.nextCount;
          if (tap.shouldCheck) void check();
        }
      : undefined,
  };
}

const STATUS: Record<AppUpdateState, string | undefined> = {
  idle: undefined,
  checking: "Checking…",
  downloading: "Downloading…",
  ready: "Update ready",
  restarting: "Restarting…",
  current: "Up to date",
};

function versionLabel(): string {
  const version = Constants.expoConfig?.version ?? "0";
  const published = Updates.isEmbeddedLaunch ? null : Updates.createdAt;
  if (!published) return version;
  const when = published.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
  return `${version} · ${when}`;
}
