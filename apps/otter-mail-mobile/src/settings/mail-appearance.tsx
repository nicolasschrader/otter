import { UNREAD_STYLE_KEY, UNREAD_STYLES, unreadStyle } from "@otter/client/mail/unread-style";
import { setSyncedPreference } from "@otter/client/preferences";
import { PickerRow } from "@otter/ui-native/components/picker-row";
import { SettingsSwitchRow } from "@otter/ui-native/components/settings";

import { setFullWidthMessages, useFullWidthMessages, usePreference } from "./preferences.ts";

const unreadStyles = (Object.keys(UNREAD_STYLES) as (keyof typeof UNREAD_STYLES)[]).map(
  (value) => ({ value, label: UNREAD_STYLES[value].label }),
);

/** Settings › Appearance's mail rows, as the Mac's Appearance pane: the message and the list. */
export function MailAppearanceRows() {
  const grouped = usePreference("otter:group-messages-by-day") !== "false";
  const fullRows = usePreference("otter:full-width-rows") === "true";
  const unread = unreadStyle(usePreference(UNREAD_STYLE_KEY));
  const fullMessages = useFullWidthMessages();
  return (
    <>
      <SettingsSwitchRow
        title="Full-width messages"
        icon="arrow.left.and.right"
        value={fullMessages}
        onValueChange={setFullWidthMessages}
      />
      <SettingsSwitchRow
        title="Group messages by day"
        description="Separate messages by day. Tap a day's heading to collapse or expand it."
        value={grouped}
        onValueChange={(value) => setSyncedPreference("otter:group-messages-by-day", String(value))}
      />
      <SettingsSwitchRow
        title="Full-width rows"
        description="Run each message edge to edge with a line between them, instead of cards."
        value={fullRows}
        onValueChange={(value) => setSyncedPreference("otter:full-width-rows", String(value))}
      />
      <PickerRow
        icon="envelope.badge"
        title="Unread mail"
        value={unread}
        options={unreadStyles}
        onChange={(style) => setSyncedPreference(UNREAD_STYLE_KEY, style)}
      />
    </>
  );
}
