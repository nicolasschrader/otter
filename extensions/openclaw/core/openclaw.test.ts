import { openClawStep } from "@otter/core/extension-kit";
import { describe, expect, it } from "vite-plus/test";
import {
  browserTabOf,
  forkEntry,
  nodeBrowserTabOf,
  normalizeOpenClawUrl,
  ownSessionRows,
  parseOpenClawSetupCode,
  sessionBrowserTargetOf,
  transcript,
} from "./openclaw.ts";

describe("OpenClaw", () => {
  it("watches the tab the chat's agent browsed in last, on the gateway's own browser", () => {
    const tab = (targetId: string, target = "host") => ({
      role: "toolResult",
      toolName: "browser",
      details: {
        browserTab: { targetId, profile: "openclaw", target, url: `https://${targetId}` },
      },
    });
    expect(browserTabOf([tab("a"), { role: "assistant" }, tab("b")])).toEqual({
      targetId: "b",
      profile: "openclaw",
      url: "https://b",
    });
    expect(browserTabOf([tab("a"), tab("b", "node")])?.targetId).toBe("a");
    expect(browserTabOf([{ role: "user" }])).toBeUndefined();
    expect(nodeBrowserTabOf([tab("b", "node")])).toEqual({ url: "https://b" });
    expect(nodeBrowserTabOf([tab("a", "host")])).toBeUndefined();
    expect(
      sessionBrowserTargetOf([
        tab("b", "node"),
        {
          role: "assistant",
          content: [
            {
              type: "tool_call",
              name: "tool_call",
              arguments: {
                id: "browser",
                args: { action: "open", target: "host", targetUrl: "https://host" },
              },
            },
          ],
        },
      ]),
    ).toEqual({ kind: "pending", url: "https://host" });
    expect(
      sessionBrowserTargetOf([
        tab("a", "host"),
        {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              name: "browser",
              arguments: {
                action: "open",
                node: "mac-studio",
                targetUrl: "https://mac-studio.example",
              },
            },
          ],
        },
      ]),
    ).toEqual({ kind: "node", url: "https://mac-studio.example" });
    expect(
      sessionBrowserTargetOf([
        {
          role: "assistant",
          content: [
            {
              type: "tool_use",
              name: "tool_call",
              input: {
                id: "mcp__openclaw__browser",
                args: { action: "open", target: "node", targetUrl: "https://wrapped" },
              },
            },
          ],
        },
      ]),
    ).toEqual({ kind: "node", url: "https://wrapped" });
    expect(
      sessionBrowserTargetOf([
        tab("a", "host"),
        {
          role: "assistant",
          content: [{ type: "toolCall", name: "browser", arguments: { action: "click" } }],
        },
      ]),
    ).toEqual({ kind: "host", targetId: "a", profile: "openclaw", url: "https://a" });
    // Explicit target: "host" or "sandbox" overrides a non-empty node selector (S16).
    expect(
      sessionBrowserTargetOf([
        {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              name: "browser",
              arguments: {
                action: "open",
                target: "host",
                node: "studio",
                targetUrl: "https://host-override.example",
              },
            },
          ],
        },
      ]),
    ).toEqual({ kind: "pending", url: "https://host-override.example" });
    expect(
      sessionBrowserTargetOf([
        {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              name: "browser",
              arguments: {
                action: "open",
                target: "sandbox",
                node: "studio",
                targetUrl: "https://sandbox-override.example",
              },
            },
          ],
        },
      ]),
    ).toEqual({ kind: "pending", url: "https://sandbox-override.example" });
    expect(
      sessionBrowserTargetOf([
        {
          role: "toolResult",
          toolName: "browser",
          details: {
            browserTab: {
              targetId: "host-with-node",
              profile: "openclaw",
              target: "host",
              node: "studio",
              url: "https://host-with-node.example",
            },
          },
        },
      ]),
    ).toEqual({
      kind: "host",
      targetId: "host-with-node",
      profile: "openclaw",
      url: "https://host-with-node.example",
    });
    // Unresolved tab-changing host calls supersede an older host result as pending (S13).
    for (const action of ["open", "new_tab", "focus", "tabs"]) {
      expect(
        sessionBrowserTargetOf([
          tab("a", "host"),
          {
            role: "assistant",
            content: [
              {
                type: "toolCall",
                id: `call-${action}`,
                name: "browser",
                arguments: { action, target: "host", targetUrl: "https://b.example" },
              },
            ],
          },
        ]),
      ).toEqual({ kind: "pending", url: "https://b.example" });
    }
    // A resolved tab-changing call that produced no browserTab does not stay stuck pending.
    expect(
      sessionBrowserTargetOf([
        tab("a", "host"),
        {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: "call-tabs",
              name: "browser",
              arguments: { action: "tabs", target: "host" },
            },
          ],
        },
        { role: "toolResult", toolCallId: "call-tabs", toolName: "browser", details: {} },
      ]),
    ).toEqual({ kind: "host", targetId: "a", profile: "openclaw", url: "https://a" });

    // S19: Sibling browser calls in one assistant message keep a pending tab switch even when a
    // sibling snapshot result for the older tab arrives first (in either sibling order).
    const siblingSnapshotFirst = [
      {
        role: "assistant",
        content: [
          {
            type: "toolCall",
            id: "call-snap-a",
            name: "browser",
            arguments: { action: "snapshot", target: "host", targetId: "a" },
          },
          {
            type: "toolCall",
            id: "call-open-b",
            name: "browser",
            arguments: { action: "open", target: "host", targetUrl: "https://b.example" },
          },
        ],
      },
      { ...tab("a", "host"), toolCallId: "call-snap-a" },
    ];
    expect(sessionBrowserTargetOf(siblingSnapshotFirst)).toEqual({
      kind: "pending",
      url: "https://b.example",
    });
    expect(
      sessionBrowserTargetOf([
        ...siblingSnapshotFirst,
        { ...tab("b", "host"), toolCallId: "call-open-b" },
      ]),
    ).toEqual({ kind: "host", targetId: "b", profile: "openclaw", url: "https://b" });
    expect(
      sessionBrowserTargetOf([
        {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: "call-open-b",
              name: "browser",
              arguments: { action: "open", target: "host", targetUrl: "https://b.example" },
            },
            {
              type: "toolCall",
              id: "call-snap-a",
              name: "browser",
              arguments: { action: "snapshot", target: "host", targetId: "a" },
            },
          ],
        },
        { ...tab("a", "host"), toolCallId: "call-snap-a" },
      ]),
    ).toEqual({ kind: "pending", url: "https://b.example" });
    // An orphaned unresolved call from an earlier assistant batch does not block a later resolved batch.
    expect(
      sessionBrowserTargetOf([
        {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: "call-stale",
              name: "browser",
              arguments: { action: "open", target: "host", targetUrl: "https://stale.example" },
            },
          ],
        },
        {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: "call-fresh",
              name: "browser",
              arguments: { action: "open", target: "host", targetUrl: "https://fresh.example" },
            },
          ],
        },
        { ...tab("fresh", "host"), toolCallId: "call-fresh" },
      ]),
    ).toEqual({ kind: "host", targetId: "fresh", profile: "openclaw", url: "https://fresh" });

    // S20: Closing the latest tab falls back to an earlier still-open tab, or none if all closed.
    const closeCall = (id: string, action: "close" | "close_tab", targetId?: string) => ({
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id,
          name: "browser",
          arguments: { action, target: "host", ...(targetId ? { targetId } : {}) },
        },
      ],
    });
    const closeOk = (toolCallId: string) => ({
      role: "toolResult",
      toolCallId,
      toolName: "browser",
      details: {},
    });
    // Explicit targetId close skips closed B and falls back to open A.
    expect(
      sessionBrowserTargetOf([
        tab("a", "host"),
        tab("b", "host"),
        closeCall("c-close-b", "close", "b"),
        closeOk("c-close-b"),
      ]),
    ).toEqual({ kind: "host", targetId: "a", profile: "openclaw", url: "https://a" });
    // S23: Targetless close whose result reports details.targetId removes the reported tab (A), keeping B.
    expect(
      sessionBrowserTargetOf([
        tab("a", "host"),
        tab("b", "host"),
        closeCall("c-close-result", "close"),
        {
          role: "toolResult",
          toolCallId: "c-close-result",
          toolName: "browser",
          details: { targetId: "a" },
        },
      ]),
    ).toEqual({ kind: "host", targetId: "b", profile: "openclaw", url: "https://b" });
    // S23: Nested `act` with `request.kind: "close"` also retires the closed tab.
    expect(
      sessionBrowserTargetOf([
        tab("a", "host"),
        tab("b", "host"),
        {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: "c-act-close",
              name: "browser",
              arguments: {
                action: "act",
                target: "host",
                targetId: "b",
                request: { kind: "close" },
              },
            },
          ],
        },
        closeOk("c-act-close"),
      ]),
    ).toEqual({ kind: "host", targetId: "a", profile: "openclaw", url: "https://a" });
    // S24: Completed node `tabs` call without details.browserTab keeps node routing instead of older host tab.
    expect(
      sessionBrowserTargetOf([
        tab("a", "host"),
        {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: "c-node-tabs",
              name: "browser",
              arguments: { action: "tabs", target: "node" },
            },
          ],
        },
        {
          role: "toolResult",
          toolCallId: "c-node-tabs",
          toolName: "browser",
          details: { tabs: [{ targetId: "node-1" }] },
        },
      ]),
    ).toEqual({ kind: "node", url: undefined });
    // Omitted targetId close closes the most recent open tab (B), then closing again closes A.
    expect(
      sessionBrowserTargetOf([
        tab("a", "host"),
        tab("b", "host"),
        closeCall("c-close-1", "close"),
        closeOk("c-close-1"),
      ]),
    ).toEqual({ kind: "host", targetId: "a", profile: "openclaw", url: "https://a" });
    expect(
      sessionBrowserTargetOf([
        tab("a", "host"),
        tab("b", "host"),
        closeCall("c-close-1", "close"),
        closeOk("c-close-1"),
        closeCall("c-close-2", "close_tab"),
        closeOk("c-close-2"),
      ]),
    ).toEqual({ kind: "none" });
    // A failed close does not remove the tab from open tabs.
    expect(
      sessionBrowserTargetOf([
        tab("a", "host"),
        tab("b", "host"),
        closeCall("c-close-fail", "close", "b"),
        { role: "toolResult", toolCallId: "c-close-fail", toolName: "browser", isError: true },
      ]),
    ).toEqual({ kind: "host", targetId: "b", profile: "openclaw", url: "https://b" });
  });

  it("excludes inherited parent rows from forked sessions until the fork writes its own", () => {
    const parentUser = {
      role: "user",
      content: "Open docs",
      __openclaw: { id: "e1", recordTimestampMs: 1_000 },
    };
    const parentTab = {
      role: "toolResult",
      toolCallId: "call-parent",
      toolName: "browser",
      details: {
        browserTab: {
          targetId: "parent-tab",
          profile: "openclaw",
          target: "host",
          url: "https://p",
        },
      },
      __openclaw: { id: "e2", recordTimestampMs: 1_100 },
    };
    const forkUser = {
      role: "user",
      content: "Open pricing",
      __openclaw: { id: "e3", recordTimestampMs: 2_500 },
    };
    const forkTab = {
      role: "toolResult",
      toolCallId: "call-fork",
      toolName: "browser",
      details: {
        browserTab: { targetId: "fork-tab", profile: "openclaw", target: "host", url: "https://f" },
      },
      __openclaw: { id: "e4", recordTimestampMs: 2_600 },
    };

    // Unforked sessions keep all rows.
    expect(ownSessionRows([parentUser, parentTab])).toEqual([parentUser, parentTab]);

    // Fork with only inherited rows -> empty via parent history comparison.
    expect(
      ownSessionRows(
        [parentUser, parentTab],
        { forkedFromParent: true, parentSessionKey: "parent" },
        [parentUser, parentTab],
      ),
    ).toEqual([]);

    // Fork with new rows -> only rows after the inherited prefix.
    expect(
      ownSessionRows(
        [parentUser, parentTab, forkUser, forkTab],
        { forkSource: { sessionKey: "parent", sessionId: "p-id", entryId: "e-cut" } },
        [parentUser, parentTab],
      ),
    ).toEqual([forkUser, forkTab]);

    // When parent history is unavailable, createdAt excludes pre-fork rows and keeps post-fork rows.
    expect(
      ownSessionRows([parentUser, parentTab], { forkedFromParent: true, createdAt: 2_000 }),
    ).toEqual([]);
    expect(
      ownSessionRows([parentUser, parentTab, forkUser, forkTab], {
        forkedFromParent: true,
        createdAt: 2_000,
      }),
    ).toEqual([forkUser, forkTab]);

    // Forked session with no boundary evidence fails closed.
    expect(
      ownSessionRows([{ role: "toolResult", details: parentTab.details }], {
        forkedFromParent: true,
      }),
    ).toEqual([]);

    // Non-empty parent history that has advanced past the fork (no overlap) does not prove
    // copied rows belong to the fork when there is no usable createdAt or explicit boundary (S12).
    const laterParentRows = [
      { role: "user", content: "Later parent turn", __openclaw: { id: "e201" } },
      { role: "assistant", content: "Later parent reply", __openclaw: { id: "e202" } },
    ];
    expect(
      ownSessionRows(
        [parentUser, parentTab],
        { forkedFromParent: true, parentSessionKey: "parent" },
        laterParentRows,
      ),
    ).toEqual([]);
    // With a usable createdAt, post-fork rows are still recovered even when parent history moved on.
    expect(
      ownSessionRows(
        [parentUser, parentTab, forkUser, forkTab],
        { forkedFromParent: true, parentSessionKey: "parent", createdAt: 2_000 },
        laterParentRows,
      ),
    ).toEqual([forkUser, forkTab]);

    // S18: A bare untagged repeated prompt at the start of both fork and advanced parent history
    // windows must NOT establish a positive fork boundary and leak the copied parent browser tab.
    const untaggedPrompt = { role: "user", content: "Continue" };
    expect(
      ownSessionRows(
        [untaggedPrompt, parentTab],
        { forkedFromParent: true, parentSessionKey: "parent" },
        [
          untaggedPrompt,
          { role: "assistant", content: "Later parent turn", __openclaw: { id: "e300" } },
        ],
      ),
    ).toEqual([]);
    // Matching timestamps on shared prefix rows DO provide strong identity.
    const timedPrompt = { role: "user", content: "Continue", timestamp: 1_000 };
    const timedParentTab = {
      role: "toolResult",
      toolName: "browser",
      timestamp: 1_100,
      details: parentTab.details,
    };
    const timedForkTab = {
      role: "toolResult",
      toolName: "browser",
      timestamp: 2_600,
      details: forkTab.details,
    };
    expect(
      ownSessionRows(
        [timedPrompt, timedParentTab, timedForkTab],
        { forkedFromParent: true, parentSessionKey: "parent" },
        [timedPrompt, timedParentTab],
      ),
    ).toEqual([timedForkTab]);
  });

  it("names OpenClaw's tools the same over MCP", () => {
    expect(openClawStep("mcp__openclaw__browser", { action: "open" }).title).toBe("Browser");
  });

  it("forks at the message sent with a request id, else counted from the last", () => {
    const sent = (id: string, key?: string) => ({
      role: "user",
      content: id,
      __openclaw: { id, ...(key ? { idempotencyKey: `${key}:user` } : {}) },
    });
    const rows = [
      sent("e1"),
      { role: "assistant", content: "hi" },
      sent("e2", "req-2"),
      { role: "assistant", content: "ok" },
      sent("e3", "req-3"),
    ];
    expect(forkEntry(rows, { requestId: "req-2", fromEnd: 0 })).toBe("e2");
    expect(forkEntry(rows, { requestId: "req-gone", fromEnd: 2 })).toBe("e1");
    expect(forkEntry(rows, { fromEnd: 0 })).toBe("e3");
    expect(forkEntry(rows, { fromEnd: 5 })).toBeUndefined();
  });

  it("doesn't show what the gateway wrote to wake the agent as your message", () => {
    const hook = {
      role: "user",
      content: "Hook Gmail personal: Sign in to pen.dev (error): ⚠️ Bash failed",
      provenance: { kind: "internal_system", sourceTool: "hook" },
      __openclaw: { id: "e2" },
    };
    const rows = [
      { role: "user", content: "Check my mail", __openclaw: { id: "e1" } },
      { role: "assistant", content: [{ type: "text", text: "Done" }] },
      hook,
      { role: "assistant", content: [{ type: "text", text: "A false alarm" }] },
    ];
    expect(transcript(rows)).toEqual([
      { role: "user", text: "Check my mail" },
      { role: "assistant", text: "Done" },
      { role: "assistant", text: "A false alarm" },
    ]);
    expect(forkEntry(rows, { fromEnd: 0 })).toBe("e1");
  });

  it("reaches the gateway over its WebSocket, whatever address is pasted", () => {
    expect(normalizeOpenClawUrl("chris-agent-01.tail1234.ts.net")).toBe(
      "wss://chris-agent-01.tail1234.ts.net",
    );
    expect(normalizeOpenClawUrl("https://chris-agent-01.tail1234.ts.net/")).toBe(
      "wss://chris-agent-01.tail1234.ts.net",
    );
    expect(normalizeOpenClawUrl("ws://127.0.0.1:18789")).toBe("ws://127.0.0.1:18789");
  });

  it("shows its shell commands as commands", () => {
    expect(openClawStep("bash", { command: "/usr/bin/bash -lc date", cwd: "/w" })).toMatchObject({
      kind: "command",
      detail: "date",
    });
    expect(openClawStep("bash", { command: "bash -lc 'ls -la'" })).toMatchObject({
      detail: "ls -la",
    });
    expect(openClawStep("web_search", { query: "otters" }).kind).toBe("web");
  });

  it("reads the address and bootstrap token from a setup code", () => {
    const code = btoa(
      JSON.stringify({ url: "wss://gw.tail1234.ts.net", bootstrapToken: "bt-1", expiresAtMs: 1 }),
    )
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    expect(parseOpenClawSetupCode(` ${code}\n`)).toEqual({
      url: "wss://gw.tail1234.ts.net",
      bootstrapToken: "bt-1",
      expiresAtMs: 1,
    });
    expect(parseOpenClawSetupCode("not a code")).toBeNull();
  });
});
