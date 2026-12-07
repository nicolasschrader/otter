import type { AgentTool } from "./tool.ts";

/** What the extensions here add to the agents' tools (Accounting's ledger): theirs while they run. */
export const contributedTools: AgentTool[] = [];

/** Otter's own tools' names (index.ts): an extension can't take one. */
const reserved = new Set<string>();

export function reserveToolNames(names: readonly string[]): void {
  for (const name of names) reserved.add(name);
}

/**
 * Adds an extension's tools to what every agent gets. A name is taken once. Returns how to take
 * them back, for an extension that fails to start.
 */
export function registerAgentTools(tools: readonly AgentTool[]): () => void {
  const taken = new Set([...reserved, ...contributedTools.map((t) => t.name)]);
  for (const tool of tools) {
    if (taken.has(tool.name)) throw new Error(`The tool ${tool.name} is already registered.`);
    taken.add(tool.name);
  }
  contributedTools.push(...tools);
  return () => {
    for (const tool of tools) contributedTools.splice(contributedTools.indexOf(tool), 1);
  };
}
