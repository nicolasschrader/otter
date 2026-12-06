import { allWorkspaces } from "./workspaces";

/** A workspace's own glyph (Drive's), as an outline: where it names the module. */
export function WorkspaceIcon({ id, className }: { id: string; className?: string }) {
  const Icon = allWorkspaces().find((w) => w.id === id)?.Icon;
  return Icon ? <Icon className={className} selected={false} /> : null;
}
