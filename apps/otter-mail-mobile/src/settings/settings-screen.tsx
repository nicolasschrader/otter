import { ipc } from "@otter/client/bridge";
import { getAccountDisplayName } from "@otter/client/mail/account-style";
import { mailApi } from "@otter/client/mail/api";
import type { ErrorReportsConfig } from "@otter/core";
import { demo, setDemo } from "@otter/mobile/demo";
import { SettingsIndex } from "@otter/mobile/settings/settings-index";
import {
  SettingsFooterText,
  SettingsRow,
  SettingsSwitchRow,
} from "@otter/ui-native/components/settings";
import { Text } from "@otter/ui-native/components/text";
import { useTheme } from "@otter/ui-native/theme";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Image } from "expo-image";
import { Stack, useRouter } from "expo-router";
import { View } from "react-native";

import otterMark from "../account/otter-mark.png";
import { usageAvailable } from "../core.ts";
import { errorReportsAvailable } from "../error-reports.ts";
import { MailboxAvatar } from "../frame/mail-places.tsx";
import { mailFailure } from "../mail/mail-actions.tsx";
import { useMailboxes } from "../mail/mailboxes.ts";
import { mailSettingsKey } from "../notifications/use-mail-notifications.ts";
import { MailAppearanceRows } from "./mail-appearance.tsx";
import { ProviderMark } from "./provider-mark.tsx";

export function SettingsScreen() {
  const { mailboxes } = useMailboxes();
  const router = useRouter();
  const theme = useTheme();
  const errorReports = useErrorReports();
  return (
    <>
      <Stack.Screen options={{ headerBackVisible: false }} />
      <Stack.Toolbar placement="left">
        <Stack.Toolbar.Button
          icon="xmark"
          tintColor={theme.colors.primary}
          accessibilityLabel="Close"
          onPress={() => router.back()}
        />
      </Stack.Toolbar>
      <SettingsIndex
        header={demo ? <DemoHeader /> : undefined}
        onOtterAccount={() => router.push("/settings/account")}
        accounts={[
          ...mailboxes
            .filter(({ alias }) => !alias)
            .map(({ look, account, enabled }) => (
              <SettingsRow
                key={look.id}
                icon={<MailboxAvatar mailbox={look} />}
                mark={<ProviderMark account={account} size={14} />}
                title={getAccountDisplayName(look)}
                value={account.signedOut ? "Signed out" : enabled ? undefined : "Mail off"}
                onPress={() =>
                  router.push({ pathname: "/settings/mailbox", params: { account: look.id } })
                }
              />
            )),
          demo ? (
            <SettingsRow
              key="add"
              icon="person.crop.circle.badge.plus"
              title="Sign in with Google"
              chevron={false}
              onPress={() => void setDemo(false)}
            />
          ) : (
            <SettingsRow
              key="add"
              icon="plus"
              title="Add account"
              onPress={() => router.push("/settings/add-account")}
            />
          ),
        ]}
        appearance={<MailAppearanceRows />}
        modules={
          <SettingsRow title="Mail" icon="envelope" onPress={() => router.push("/settings/mail")} />
        }
        usage={usageAvailable}
        shared={errorReports.row}
        sharedFooter={errorReports.footer}
        onLicenses={() => router.push("/settings/licenses")}
      />
    </>
  );
}

function DemoHeader() {
  return (
    <View style={{ alignItems: "center", paddingVertical: 15, gap: 5 }}>
      <Image
        source={otterMark}
        accessible={false}
        style={{ width: 58, height: 58, borderRadius: 29 }}
      />
      <Text size="xl" weight="semibold">
        Demo mailbox
      </Text>
      <Text color="mutedForeground" style={{ textAlign: "center" }}>
        Pretend mail, to try Otter Mail. Nothing here reaches Google.
      </Text>
    </View>
  );
}

function useErrorReports() {
  const queries = useQueryClient();
  const settings = useQuery({ queryKey: mailSettingsKey, queryFn: mailApi.getSyncSettings });
  const config = useQuery({
    queryKey: ["errorReports:config"],
    queryFn: () => ipc<ErrorReportsConfig>("errorReports:config"),
    enabled: errorReportsAvailable,
  });
  const update = useMutation({
    mutationFn: (errorReports: boolean) => mailApi.setSyncSettings({ errorReports }),
    onSuccess: (data) => queries.setQueryData(mailSettingsKey, data),
    onError: mailFailure,
  });
  if (!errorReportsAvailable || !settings.data) return {};
  return {
    row: (
      <SettingsSwitchRow
        icon="ant"
        title="Send error reports"
        value={update.isPending ? update.variables : settings.data.errorReports}
        onValueChange={(value) => update.mutate(value)}
      />
    ),
    footer: (
      <SettingsFooterText selectable>
        Error reports say what broke and where, never your mail, passwords or sign-in tokens.
        {config.data ? ` Report ID ${config.data.reportId}` : ""}
      </SettingsFooterText>
    ),
  };
}
