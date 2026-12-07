import type { BrowserStreamHandlers, BrowserStreamView } from "@otter/client/agents/agent-browser";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { createWebBrowserSession, type WebBrowserSessionState } from "./agent-browser-session";

afterEach(() => {
  vi.useRealTimers();
  delete (globalThis as { desktopBridge?: unknown }).desktopBridge;
});

describe("web live browser session visibility lifecycle", () => {
  it("pauses stream, event polling, control heartbeat, and tab-switch probes when hidden, and resolves target on return", async () => {
    vi.useFakeTimers();

    let eventsCalls = 0;
    const inputCalls: unknown[] = [];
    const viewCalls: unknown[] = [];
    let viewResponses: Array<
      { targetId: string; url: string; page: string; profile?: string } | Error
    > = [
      // Initial connect -> tab-1
      { targetId: "tab-1", url: "wss://gw/screencast/1", page: "https://one.example" },
      // Tab-switch probe fails once so a retry timer is armed before tab hides
      new Error("transient blip"),
      // Returning to visible resolves the current target -> tab-2
      { targetId: "tab-2", url: "wss://gw/screencast/2", page: "https://two.example" },
    ];

    const invoke = vi.fn(async (channel: string, params: Record<string, unknown>) => {
      if (channel === "agent:browserView") {
        viewCalls.push(params);
        const next = viewResponses.shift();
        if (next instanceof Error) throw next;
        return next ?? null;
      }
      if (channel === "agent:browserInput") {
        inputCalls.push(params);
        return {};
      }
      if (channel === "agent:browserEvents") {
        eventsCalls += 1;
        // First poll per tab returns immediately; subsequent polls wait until resolved or stopped.
        if (params.since === undefined) {
          return { run: "r1", seq: 1, dialog: null, field: false, events: [] };
        }
        return new Promise(() => {});
      }
      return null;
    });
    (globalThis as { desktopBridge?: unknown }).desktopBridge = { invoke };

    const states: WebBrowserSessionState[] = [];
    const openedViews: BrowserStreamView[] = [];
    const closeFns: ReturnType<typeof vi.fn>[] = [];
    let latestHandlers: BrowserStreamHandlers | undefined;
    const detachFns: ReturnType<typeof vi.fn>[] = [];

    const session = createWebBrowserSession({
      provider: "openclaw",
      sessionId: "s1",
      visible: true,
      browsing: false,
      activity: 1,
      size: () => ({ width: 1280, height: 800 }),
      onState: (s) => states.push(s),
      onEvent: () => {},
      onDialog: () => {},
      openStream: (view, handlers) => {
        openedViews.push(view);
        latestHandlers = handlers;
        const close = vi.fn();
        closeFns.push(close);
        return close;
      },
      attachControl: () => {
        const detach = vi.fn();
        detachFns.push(detach);
        return { send: vi.fn(), detach };
      },
    });

    await vi.advanceTimersByTimeAsync(0);
    latestHandlers!.onLive();
    expect(states.at(-1)).toMatchObject({
      status: "live",
      tab: { targetId: "tab-1" },
      controlling: false,
    });
    expect(eventsCalls).toBe(2); // initial since:undefined + first long-poll

    // User takes control -> take:true + heartbeat after 10s.
    session.setControlling(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(states.at(-1)?.controlling).toBe(true);
    expect(inputCalls).toEqual([{ provider: "openclaw", targetId: "tab-1", take: true }]);

    await vi.advanceTimersByTimeAsync(10_000);
    expect(inputCalls).toHaveLength(2);

    // Activity starts a tab-switch probe which fails transiently and arms a backoff retry.
    session.update({ visible: true, browsing: false, activity: 2 });
    await vi.advanceTimersByTimeAsync(0);
    expect(viewCalls).toHaveLength(2);

    // Hiding the Otter tab closes the stream, releases control, cancels tab-switch retries,
    // and stops event polling & control heartbeats.
    session.update({ visible: false, browsing: false, activity: 2 });
    await vi.advanceTimersByTimeAsync(0);
    expect(closeFns[0]).toHaveBeenCalledTimes(1);
    expect(detachFns[0]).toHaveBeenCalledTimes(1);
    expect(states.at(-1)).toMatchObject({ tab: null, controlling: false });
    expect(inputCalls.at(-1)).toEqual({ provider: "openclaw", targetId: "tab-1", take: false });

    const viewsAtHide = viewCalls.length;
    const inputsAtHide = inputCalls.length;
    const eventsAtHide = eventsCalls;

    // While hidden, advancing time and receiving new activity must not poll, heartbeat, or probe.
    session.update({ visible: false, browsing: false, activity: 3 });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(viewCalls).toHaveLength(viewsAtHide);
    expect(inputCalls).toHaveLength(inputsAtHide);
    expect(eventsCalls).toBe(eventsAtHide);

    // Returning to visible resolves the current target cleanly (tab-2) without re-taking control.
    session.update({ visible: true, browsing: false, activity: 3 });
    await vi.advanceTimersByTimeAsync(0);
    expect(viewCalls).toHaveLength(viewsAtHide + 1);
    expect(openedViews.at(-1)?.targetId).toBe("tab-2");
    latestHandlers!.onLive();
    expect(states.at(-1)).toMatchObject({
      status: "live",
      page: "https://two.example",
      tab: { targetId: "tab-2" },
      controlling: false,
    });
    expect(eventsCalls).toBe(eventsAtHide + 2);
    expect(inputCalls).toHaveLength(inputsAtHide);

    session.dispose();
    expect(closeFns[1]).toHaveBeenCalledTimes(1);
  });
});
