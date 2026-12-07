export type SettingsTarget = {
  pane?:
    | "general"
    | "accounts"
    | "appearance"
    | "keybindings"
    | "mail"
    | "calendar"
    | "drive"
    | "accounting"
    | "agents"
    | "integrations"
    | "browser";
  item?: string;
};

let pendingTarget: SettingsTarget | null = null;

export function setSettingsTarget(target: SettingsTarget): void {
  pendingTarget = target;
}

export function takeSettingsTarget(): SettingsTarget | null {
  const target = pendingTarget;
  pendingTarget = null;
  return target;
}
