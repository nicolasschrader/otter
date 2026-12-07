import {
  createBrowserViewController,
  followBrowser,
  holdBrowser,
  type BrowserEvent,
  type BrowserStreamHandlers,
  type BrowserStreamView,
  type BrowserTab,
  type BrowserViewerState,
  type PageDialog,
} from "@otter/client/agents/agent-browser";
import type { ProviderKind } from "@otter/client/agents/api";

export type WebBrowserSessionState = BrowserViewerState & {
  controlling: boolean;
  taking: boolean;
  controlError: string | null;
};

type ControlHandle = {
  send: (event: { type: string; [key: string]: unknown }) => void;
  detach: () => void;
};

type HeldControl = {
  target: BrowserTab;
  active: boolean;
  hold: ReturnType<typeof holdBrowser>;
  control: ControlHandle | null;
};

const pendingReleases = new Map<string, Promise<void>>();

const releaseKey = (provider: ProviderKind, target: BrowserTab) =>
  `${provider}\0${target.profile ?? ""}\0${target.targetId}`;

/**
 * Coordinates the web live browser viewer's lifecycle: ties the screencast stream, tab-switch
 * probes, event long-polling, and control lock/heartbeat to page visibility (`visible`) so hiding
 * the tab pauses all network activity and releases control, and returning resolves the current tab
 * cleanly.
 */
export function createWebBrowserSession({
  provider,
  sessionId,
  visible: initialVisible,
  browsing: initialBrowsing,
  activity: initialActivity,
  size,
  onState,
  onEvent,
  onDialog,
  openStream,
  attachControl,
}: {
  provider: ProviderKind;
  sessionId: string;
  visible: boolean;
  browsing: boolean;
  activity: number;
  size: () => { width: number; height: number };
  onState: (state: WebBrowserSessionState) => void;
  onEvent: (event: BrowserEvent, controlling: boolean) => void;
  onDialog: (dialog: PageDialog | null) => void;
  openStream: (view: BrowserStreamView, handlers: BrowserStreamHandlers) => () => void;
  attachControl: (
    send: (seq: number, events: unknown[]) => Promise<unknown>,
    onLost: (error: unknown) => void,
  ) => ControlHandle;
}) {
  let visible = initialVisible;
  let disposed = false;
  let controlling = false;
  let controlError: string | null = null;
  let viewerState: BrowserViewerState = {
    status: "connecting",
    problem: "",
    page: undefined,
    tab: null,
  };
  let currentTab: BrowserTab | null = null;
  let unfollow: (() => void) | undefined;
  let held: HeldControl | null = null;
  let controlGen = 0;
  let taking = false;

  const emit = () => {
    if (disposed) return;
    onState({
      ...viewerState,
      controlling,
      taking,
      controlError,
    });
  };

  const stopFollowing = () => {
    unfollow?.();
    unfollow = undefined;
  };

  const releaseControl = (error?: string | null) => {
    controlGen += 1;
    taking = false;
    if (held) {
      const current = held;
      held = null;
      current.active = false;
      current.control?.detach();
      current.control = null;
      const key = releaseKey(provider, current.target);
      const released = current.hold.release().catch(() => {});
      const prev = pendingReleases.get(key);
      const next = (prev ? Promise.all([prev, released]).then(() => {}) : released).finally(() => {
        if (pendingReleases.get(key) === next) pendingReleases.delete(key);
      });
      pendingReleases.set(key, next);
    }
    controlling = false;
    if (error !== undefined) controlError = error;
  };

  const syncTab = (nextTab: BrowserTab | null) => {
    const same =
      currentTab?.targetId === nextTab?.targetId && currentTab?.profile === nextTab?.profile;
    if (same) return;
    currentTab = nextTab;
    stopFollowing();
    releaseControl();
    onDialog(null);
    if (nextTab && visible && !disposed) {
      unfollow = followBrowser(provider, nextTab, {
        onDialog,
        onEvent: (event) => onEvent(event, controlling),
      });
    }
  };

  const controller = createBrowserViewController({
    provider,
    sessionId,
    active: visible,
    browsing: initialBrowsing,
    activity: initialActivity,
    size,
    onState(next) {
      viewerState = next;
      syncTab(visible ? next.tab : null);
      emit();
    },
    openStream,
  });

  return {
    update(next: { visible?: boolean; browsing?: boolean; activity?: number }) {
      if (disposed) return;
      const nextVisible = next.visible ?? visible;
      const hid = visible && !nextVisible;
      visible = nextVisible;
      if (hid) {
        stopFollowing();
        releaseControl();
        currentTab = null;
        onDialog(null);
      }
      controller.update({
        active: visible,
        browsing: next.browsing,
        activity: next.activity,
      });
    },

    setControlling(on: boolean) {
      if (disposed) return;
      if (!on) {
        releaseControl(null);
        emit();
        return;
      }
      if (!visible || !currentTab || held || taking) return;
      const target = currentTab;
      const key = releaseKey(provider, target);
      const gen = ++controlGen;
      taking = true;
      controlError = null;
      emit();

      const startHold = () => {
        if (
          disposed ||
          !visible ||
          gen !== controlGen ||
          currentTab?.targetId !== target.targetId ||
          currentTab?.profile !== target.profile ||
          held
        ) {
          if (gen === controlGen) {
            taking = false;
            controlling = false;
            emit();
          }
          return;
        }
        const pending = pendingReleases.get(key);
        if (pending) {
          void pending.then(startHold);
          return;
        }
        const entry: HeldControl = {
          target,
          active: true,
          hold: null as unknown as ReturnType<typeof holdBrowser>,
          control: null,
        };
        const lost = (error: unknown) => {
          if (!entry.active) return;
          releaseControl(error instanceof Error ? error.message : "Lost control of the tab.");
          emit();
        };
        entry.hold = holdBrowser(provider, target, lost);
        if (!entry.active || disposed) return;
        held = entry;
        void entry.hold.ready.then(
          () => {
            if (
              !entry.active ||
              disposed ||
              !visible ||
              gen !== controlGen ||
              held !== entry ||
              currentTab?.targetId !== target.targetId ||
              currentTab?.profile !== target.profile
            ) {
              return;
            }
            entry.control = attachControl(entry.hold.send, lost);
            if (!entry.active || disposed || held !== entry) {
              entry.control.detach();
              entry.control = null;
              return;
            }
            taking = false;
            controlling = true;
            emit();
          },
          () => {
            // `holdBrowser` reports failures via `lost` unless already released.
          },
        );
      };

      startHold();
    },

    send(event: { type: string; [key: string]: unknown }) {
      if (controlling) held?.control?.send(event);
    },

    dispose() {
      disposed = true;
      stopFollowing();
      releaseControl();
      controller.dispose();
    },
  };
}
