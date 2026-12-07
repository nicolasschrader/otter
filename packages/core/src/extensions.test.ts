import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("./logger.ts", () => ({ logger: { error: () => {}, info: () => {} } }));

import { activateExtensions, registeredAgents } from "./extensions.ts";
import { handle, registeredHandlers } from "./ipc.ts";
import { followUiPreferences } from "./modules.ts";
import { setPlatform, type Platform } from "./platform.ts";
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

  it("gives an extension's tools only while the user has it on: its Lab, then its module", async () => {
    const tools = () =>
      agentTools({ mode: () => "full-access", turn: () => null }).map((t) => t.name);
    await activateExtensions([
      {
        manifest: {
          ...manifest("books"),
          lab: "modules:accounting",
          contributes: { workspaces: [{ id: "books", title: "Books" }] },
        },
        activate({ registerTools }) {
          registerTools([
            {
              name: "read_books",
              title: "Read books",
              description: "Reads the books.",
              input: { type: "object", properties: {} },
              readOnly: true,
              run: async () => null,
            },
          ]);
        },
      },
    ]);
    setPlatform({ releaseTrack: "dev" } as Platform);
    expect(tools()).not.toContain("read_books");
    followUiPreferences({ "otter:labs": JSON.stringify({ "modules:accounting": true }) });
    expect(tools()).toContain("read_books");
    followUiPreferences({
      "otter:labs": JSON.stringify({ "modules:accounting": true }),
      "otter:modules": JSON.stringify({ books: false }),
    });
    expect(tools()).not.toContain("read_books");
    // The Lab shows on dev runs only: a release doesn't have it, whatever was chosen.
    setPlatform({ releaseTrack: "stable" } as Platform);
    followUiPreferences({ "otter:labs": JSON.stringify({ "modules:accounting": true }) });
    expect(tools()).not.toContain("read_books");
  });
});
