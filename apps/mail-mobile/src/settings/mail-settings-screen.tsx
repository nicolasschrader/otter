import {
  getAdvanceDirection,
  setAdvanceDirection,
  type AdvanceDirection,
} from "@otter/client/mail/advance-direction";
import { mailApi, type NotificationsMode } from "@otter/client/mail/api";
import { UNREAD_STYLE_KEY, UNREAD_STYLES, unreadStyle } from "@otter/client/mail/unread-style";
import { setSyncedPreference } from "@otter/client/preferences";
import { PickerRow } from "@otter/ui-native/components/picker-row";
import {
  SettingsPage,
  SettingsRow,
  SettingsSection,
  SettingsSwitchRow,
} from "@otter/ui-native/components/settings";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { requestPermissionsAsync } from "expo-notifications";
import { useRouter } from "expo-router";

import { fake } from "../core.ts";
import { mailFailure } from "../mail/mail-actions.tsx";
import { useMailboxes } from "../mail/mailboxes.ts";
import {
  effectiveLanguages,
  languageName,
  useTranslationSettings,
  useUpdateTranslationSettings,
} from "../mail/translation.ts";
import { mailSettingsKey } from "../notifications/use-mail-notifications.ts";
import { setFullWidthMessages, useFullWidthMessages, usePreference } from "./preferences.ts";

const advance: { value: AdvanceDirection; label: string }[] = [
  { value: "next", label: "Next message" },
  { value: "previous", label: "Previous message" },
  { value: "none", label: "Back to the list" },
];

const notifications: { value: NotificationsMode; label: string }[] = [
  { value: "off", label: "Off" },
  { value: "inbox", label: "Inbox only" },
  { value: "all", label: "All new mail" },
];

const unreadStyles = (Object.keys(UNREAD_STYLES) as (keyof typeof UNREAD_STYLES)[]).map(
  (value) => ({ value, label: UNREAD_STYLES[value].label }),
);

/** Settings › Mail, as the Mac's Mail pane: the mailboxes, new mail, reading, the list, translation. */
export function MailSettingsScreen() {
  const { mailboxes } = useMailboxes();
  const router = useRouter();
  const queries = useQueryClient();
  const grouped = usePreference("otter:group-messages-by-day") !== "false";
  const fullRows = usePreference("otter:full-width-rows") === "true";
  const unread = unreadStyle(usePreference(UNREAD_STYLE_KEY));
  const fullMessages = useFullWidthMessages();
  usePreference("gmail:advance-direction");
  const settings = useQuery({ queryKey: mailSettingsKey, queryFn: mailApi.getSyncSettings });
  const translation = useTranslationSettings().data;
  const updateTranslation = useUpdateTranslationSettings();
  const read = effectiveLanguages(translation).map(languageName);
  const update = useMutation({
    mutationFn: (mode: NotificationsMode) => mailApi.setSyncSettings({ notificationsMode: mode }),
    onSuccess: (data) => {
      queries.setQueryData(mailSettingsKey, data);
      if (data.notificationsMode !== "off") void requestPermissionsAsync().catch(mailFailure);
    },
    onError: mailFailure,
  });
  return (
    <SettingsPage>
      <SettingsSection footer="What the mailbox list shows, in its order: each account's mailbox, alias mailboxes and custom mailboxes.">
        <SettingsRow
          icon="tray.2"
          title="Mailboxes"
          value={`${mailboxes.filter(({ enabled }) => enabled).length} on`}
          onPress={() => router.push("/settings/mailboxes")}
        />
      </SettingsSection>
      <SettingsSection
        title="New mail"
        footer={
          fake
            ? undefined
            : "Connect background notifications for each mailbox to receive alerts while the app is closed. Alerts are sent only for verified new mail; sender and preview load on this iPhone."
        }
      >
        {settings.data && (
          <PickerRow
            icon="bell"
            title="Notifications"
            value={settings.data.notificationsMode}
            options={notifications}
            onChange={(choice) => update.mutate(choice)}
          />
        )}
        {!fake && (
          <SettingsRow
            icon="bell.badge"
            title="Background notifications"
            onPress={() => router.push("/settings/mailboxes")}
          />
        )}
      </SettingsSection>
      <SettingsSection title="Reading">
        <PickerRow
          icon="arrow.turn.down.right"
          title="After archive"
          value={getAdvanceDirection()}
          options={advance}
          onChange={setAdvanceDirection}
        />
        <SettingsSwitchRow
          title="Full-width messages"
          icon="arrow.left.and.right"
          value={fullMessages}
          onValueChange={setFullWidthMessages}
        />
      </SettingsSection>
      <SettingsSection title="Message list">
        <SettingsSwitchRow
          title="Group messages by day"
          description="Separate messages by day. Tap a day's heading to collapse or expand it."
          value={grouped}
          onValueChange={(value) =>
            setSyncedPreference("otter:group-messages-by-day", String(value))
          }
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
      </SettingsSection>
      <SettingsSection
        title="Translation"
        footer="Mail in other languages is translated on this iPhone, by Apple's Translation."
      >
        <SettingsRow
          icon="character.bubble"
          title="Languages I read"
          value={read.length > 2 ? `${read[0]} +${read.length - 1}` : read.join(", ")}
          onPress={() => router.push("/settings/languages")}
        />
        <SettingsSwitchRow
          icon="translate"
          title="Translate automatically"
          value={translation?.autoTranslate ?? false}
          onValueChange={(autoTranslate) => updateTranslation.mutate({ autoTranslate })}
        />
      </SettingsSection>
    </SettingsPage>
  );
}
