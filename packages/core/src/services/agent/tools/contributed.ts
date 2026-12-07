import type { AgentTool } from "./tool.ts";

const contributed: { tool: AgentTool; on: () => boolean }[] = [];

/** What the extensions here add to the agents' tools (Accounting's ledger), each while its extension is on. */
export const contributedTools = (): AgentTool[] =>
  contributed.filter(({ on }) => on()).map(({ tool }) => tool);

/** Otter's own tools' names (index.ts): an extension can't take one. */
const reserved = new Set<string>();

export function reserveToolNames(names: readonly string[]): void {
  for (const name of names) reserved.add(name);
}

/**
 * Adds an extension's tools to what every agent gets while `on` says the user has the extension
 * on. A name is taken once. Returns how to take them back, for an extension that fails to start.
 */
export function registerAgentTools(tools: readonly AgentTool[], on: () => boolean): () => void {
  const taken = new Set([...reserved, ...contributed.map(({ tool }) => tool.name)]);
  for (const tool of tools) {
    if (taken.has(tool.name)) throw new Error(`The tool ${tool.name} is already registered.`);
    taken.add(tool.name);
  }
  const added = tools.map((tool) => ({ tool, on }));
  contributed.push(...added);
  return () => {
    for (const one of added) contributed.splice(contributed.indexOf(one), 1);
  };
}
