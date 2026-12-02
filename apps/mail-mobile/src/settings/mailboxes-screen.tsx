import { getAccountDisplayName } from "@otter/client/mail/account-style";
import { memberName } from "@otter/client/mail/custom-mailboxes";
import { demo } from "@otter/mobile/demo";
import {
  SettingsPage,
  SettingsRow,
  SettingsSection,
  SettingsSwitchRow,
} from "@otter/ui-native/components/settings";
import { useRouter } from "expo-router";

import { MailboxAvatar } from "../frame/mail-places.tsx";
import { useMailboxes } from "../mail/mailboxes.ts";
import { setMailboxArrangement, useMailboxArrangement } from "./preferences.ts";
import { ProviderMark } from "./provider-mark.tsx";

export function MailboxesScreen() {
  const { mailboxes, customs } = useMailboxes();
  const arrangement = useMailboxArrangement();
  const router = useRouter();
  const first = mailboxes.find(({ enabled }) => enabled);
  return (
    <SettingsPage>
      <SettingsSection>
        {!router.canGoBack() && first ? (
          <SettingsRow
            title="Open Inbox"
            icon="tray"
            onPress={() =>
              router.replace({
                pathname: "/mail/[account]/[label]",
                params: { account: first.look.id, label: "INBOX" },
              })
            }
          />
        ) : null}
        {mailboxes.map(({ look, enabled, account, alias }) => (
          <SettingsRow
            key={look.id}
            icon={<MailboxAvatar mailbox={look} />}
            mark={alias ? undefined : <ProviderMark account={account} size={14} />}
            title={getAccountDisplayName(look)}
            value={account.signedOut ? "Signed out" : enabled ? undefined : "Off"}
            onPress={() =>
              router.push({ pathname: "/settings/mailbox", params: { account: look.id } })
            }
          />
        ))}
        {demo ? null : (
          <SettingsRow
            icon="plus"
            title="Manage connections"
            onPress={() => router.push("/settings/account")}
          />
        )}
      </SettingsSection>
      {customs.length > 0 ? (
        <SettingsSection
          title="Custom mailboxes"
          footer="Several mailboxes as one. Make and change them on the Mac or the web."
        >
          {customs.map(({ look, custom, members, enabled }) => (
            <SettingsSwitchRow
              key={look.id}
              icon={<MailboxAvatar mailbox={look} />}
              title={getAccountDisplayName(look)}
              description={
                custom.mailboxes === "all"
                  ? "Every mailbox"
                  : members.map(memberName).join(", ") || "None on this iPhone"
              }
              value={enabled}
              onValueChange={(on) =>
                setMailboxArrangement({
                  ...arrangement,
                  off: on
                    ? arrangement.off.filter((id) => id !== look.id)
                    : [...arrangement.off, look.id],
                })
              }
            />
          ))}
        </SettingsSection>
      ) : null}
    </SettingsPage>
  );
}
