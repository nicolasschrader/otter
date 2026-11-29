import type { AgentSettings, RuntimeMode } from "@otter/core/extension-kit";

export type OpenClawSettings = AgentSettings & {
  url: string;
  model: string;
  /** The gateway's agents turned off: none of their chats run, and new ones don't start on them. */
  disabledAgents: string[];
  /** Whether Otter's tools (mail, calendars, the browser) ask before a change; the gateway asks for its own. */
  runtimeMode: RuntimeMode;
};

export const OPENCLAW_DEFAULTS: OpenClawSettings = {
  enabled: true,
  url: "",
  model: "",
  disabledAgents: [],
  runtimeMode: "approval-required",
};
