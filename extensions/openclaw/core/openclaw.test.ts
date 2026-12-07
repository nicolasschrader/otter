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
