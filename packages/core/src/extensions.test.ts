import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("./logger.ts", () => ({ logger: { error: () => {}, info: () => {} } }));

import { activateExtensions, registeredAgents } from "./extensions.ts";
import { handle, registeredHandlers } from "./ipc.ts";
import { agentTools, type AgentTool } from "./services/agent/tools/index.ts";
import type { AgentType } from "./services/agent/types.ts";

const manifest = (id: string) => ({
  id,
  name: id,
  description: id,
  category: "mail" as const,
  dataUse: "",
});

describe("activating extensions", () => {
  it("drops what an extension registered when it fails, and keeps the others", async () => {
    await activateExtensions([
      {
        manifest: manifest("broken"),
        activate({ handle: serve, registerAgent }) {
          serve("broken:one", () => 1);
          registerAgent({ kind: "broken" } as AgentType);
          throw new Error("boom");
        },
      },
      {
        manifest: manifest("fine"),
        activate({ handle: serve }) {
          serve("fine:one", () => 1);
        },
      },
    ]);
    expect(registeredHandlers().has("broken:one")).toBe(false);
    expect(registeredAgents().has("broken")).toBe(false);
    expect(registeredHandlers().has("fine:one")).toBe(true);
  });

  it("refuses a channel another part of the app serves", async () => {
    handle("taken:channel", () => "core's");
    await activateExtensions([
      {
        manifest: manifest("greedy"),
        activate({ handle: serve }) {
          serve("taken:channel", () => "greedy's");
        },
      },
    ]);
    expect(registeredHandlers().get("taken:channel")!(undefined)).toBe("core's");
  });

  it("gives every agent an extension's tools, once, and none of one that failed", async () => {
    const tool = (name: string): AgentTool => ({
      name,
      title: name,
      description: name,
      input: { type: "object", properties: {} },
      readOnly: true,
      run: async () => name,
    });
    await activateExtensions([
      {
        manifest: manifest("ledger"),
        activate({ registerTools }) {
          registerTools([tool("read_ledger")]);
        },
      },
      {
        manifest: manifest("copycat"),
        activate({ registerTools }) {
          registerTools([tool("its_own")]);
          registerTools([tool("read_ledger")]);
        },
      },
      {
        manifest: manifest("mail-thief"),
        activate({ registerTools }) {
          registerTools([tool("search_mail")]);
        },
      },
    ]);
    const names = agentTools({ mode: () => "full-access", turn: () => null }).map((t) => t.name);
    expect(names.filter((n) => n === "read_ledger")).toHaveLength(1);
    expect(names.filter((n) => n === "search_mail")).toHaveLength(1);
    expect(names).not.toContain("its_own");
  });
});
