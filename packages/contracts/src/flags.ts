import type { AppPlatform } from "./extensions.ts";

/** Which build the app is: a dev run, a nightly or a stable release. */
export type ReleaseTrack = "dev" | "nightly" | "stable";

export type LabStage = "alpha" | "beta";

/** The tracks a flag shows on: `dev` only on dev runs, `nightly` on dev and nightly, `all` everywhere. */
export type FlagVisibility = "dev" | "nightly" | "all";

/** `synced` follows the Otter account to each device; `local` stays on this one. */
export type FlagScope = "synced" | "local";

type FlagBase = {
  id: string;
  title: string;
  description: string;
  stage: LabStage;
  visibility: FlagVisibility;
  scope: FlagScope;
  /** Which platforms have this flag; absent means all. */
  platforms?: readonly AppPlatform[];
  /** A Settings pane that goes with the flag. */
  link?: { label: string; pane: string };
};

export type BooleanFlagDefinition = FlagBase & {
  kind: "boolean";
  defaultValue: boolean;
};

export type SelectFlagDefinition<T extends string = string> = FlagBase & {
  kind: "select";
  options: readonly { value: T; label: string }[];
  defaultValue: T;
};

export type FlagDefinition = BooleanFlagDefinition | SelectFlagDefinition;

/**
 * Settings → Labs. A setting for work in progress is one entry here, read with
 * `useLab("its-id")` (`@otter/client/flags`); delete the entry when the work lands.
 */
export const LAB_FLAGS = [
  {
    id: "sidebar:compact-rail",
    title: "Compact module rail",
    description: "Tighter icon spacing in the left rail so more modules fit without scrolling.",
    kind: "boolean",
    defaultValue: false,
    stage: "beta",
    visibility: "all",
    scope: "synced",
  },
  {
    id: "browser:new-tab-home",
    title: "Browser new tab page",
    description: "What opens when you create a blank tab in the Browser module.",
    kind: "select",
    options: [
      { value: "pinned", label: "Pinned sites" },
      { value: "blank", label: "Blank page" },
    ],
    defaultValue: "pinned",
    stage: "beta",
    visibility: "all",
    scope: "synced",
    platforms: ["mac", "linux"],
  },
  {
    // Not on stable: deleting an Otter account doesn't delete its Accounting workspaces yet.
    id: "modules:accounting",
    title: "Accounting",
    description:
      "A module for your accounts and what moved through them: statements, bank connections, receipts and a forecast. It may not stay.",
    kind: "boolean",
    defaultValue: false,
    stage: "alpha",
    visibility: "nightly",
    scope: "synced",
    platforms: ["mac", "linux", "web"],
    link: { label: "Turn it on in Modules", pane: "modules" },
  },
  {
    id: "labs:show-all-channels",
    title: "Preview dev & nightly labs",
    description: "Show experimental flags that are normally hidden on this release channel.",
    kind: "boolean",
    defaultValue: false,
    stage: "alpha",
    visibility: "nightly",
    scope: "local",
  },
] as const satisfies readonly FlagDefinition[];

export type LabFlag = (typeof LAB_FLAGS)[number];
export type LabFlagId = LabFlag["id"];

export type LabFlagValue<Id extends LabFlagId> =
  Extract<LabFlag, { id: Id }> extends infer F
    ? F extends { kind: "select"; options: readonly { value: infer V }[] }
      ? V
      : boolean
    : never;

export const LAB_FLAGS_BY_ID = Object.fromEntries(
  LAB_FLAGS.map((flag) => [flag.id, flag]),
) as unknown as Readonly<Record<LabFlagId, LabFlag>>;

export function isLabFlagId(value: string): value is LabFlagId {
  return Object.hasOwn(LAB_FLAGS_BY_ID, value);
}

export function isVisibleOnTrack(visibility: FlagVisibility, track: ReleaseTrack): boolean {
  if (visibility === "all") return true;
  if (visibility === "nightly") return track !== "stable";
  return track === "dev";
}

/** `raw` as the flag's value, or undefined when it isn't one. */
export function parseLabValue(def: BooleanFlagDefinition, raw: unknown): boolean | undefined;
export function parseLabValue<T extends string>(
  def: SelectFlagDefinition<T>,
  raw: unknown,
): T | undefined;
export function parseLabValue(def: FlagDefinition, raw: unknown): boolean | string | undefined;
export function parseLabValue(def: FlagDefinition, raw: unknown): boolean | string | undefined {
  if (def.kind === "boolean") return typeof raw === "boolean" ? raw : undefined;
  return typeof raw === "string" && def.options.some((o) => o.value === raw) ? raw : undefined;
}

/** What the Otter account sets for its user (the relay's `/v1/me`), over their own choices. */
export type AccountFlagOverrides = Partial<Record<string, boolean | string>>;

export type LabResolution = {
  userValue: unknown;
  accountOverrides: AccountFlagOverrides;
  track: ReleaseTrack;
  previewAllChannels?: boolean;
};

/** The account's override, else the user's choice where the flag shows on this track, else its default. */
export function resolveLabValue(def: BooleanFlagDefinition, input: LabResolution): boolean;
export function resolveLabValue<T extends string>(
  def: SelectFlagDefinition<T>,
  input: LabResolution,
): T;
export function resolveLabValue(def: FlagDefinition, input: LabResolution): boolean | string;
export function resolveLabValue(
  def: FlagDefinition,
  { userValue, accountOverrides, track, previewAllChannels }: LabResolution,
): boolean | string {
  const forced = parseLabValue(def, accountOverrides[def.id]);
  if (forced !== undefined) return forced;
  if (!previewAllChannels && !isVisibleOnTrack(def.visibility, track)) return def.defaultValue;
  return parseLabValue(def, userValue) ?? def.defaultValue;
}
