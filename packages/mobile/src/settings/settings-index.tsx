import {
  SettingsFooterText,
  SettingsPage,
  SettingsSection,
} from "@otter/ui-native/components/settings";
import type { ReactNode } from "react";

import { AboutSection, ColorSchemeRow, UsageRow } from "./general.tsx";
import { OtterAccountRow } from "./otter-account.tsx";

/**
 * Settings' first page, the same in both apps, as the Mac's and the web's: the Otter account,
 * the accounts the app uses, Appearance (how everything looks, the app's modules' too), the
 * app's modules (each its own page), About.
 * What differs between the apps is in the slots, never in the order.
 */
export function SettingsIndex({
  header,
  onOtterAccount,
  accounts,
  appearance,
  modules,
  usage,
  shared,
  sharedFooter,
  onLicenses,
  children,
}: {
  /** Instead of the Otter account's row (the Mail app's demo mailbox). */
  header?: ReactNode;
  onOtterAccount: () => void;
  /** The accounts' rows and Add account, in an app that uses them. */
  accounts?: ReactNode;
  /** After the color scheme: how the app's modules look (the message list). */
  appearance?: ReactNode;
  /** A row each, to the module's page. */
  modules: ReactNode;
  /** Whether usage can be shared from this app. */
  usage: boolean;
  /** What else the app can share (error reports), as switches in About. */
  shared?: ReactNode;
  sharedFooter?: ReactNode;
  onLicenses: () => void;
  /** After About (development tools). */
  children?: ReactNode;
}) {
  return (
    <SettingsPage>
      {header ?? <OtterAccountRow onPress={onOtterAccount} />}
      {accounts ? <SettingsSection title="Accounts">{accounts}</SettingsSection> : null}
      <SettingsSection title="Appearance">
        <ColorSchemeRow />
        {appearance}
      </SettingsSection>
      <SettingsSection title="Modules">{modules}</SettingsSection>
      <AboutSection
        onLicenses={onLicenses}
        footer={
          usage || shared ? (
            <>
              {usage ? (
                <SettingsFooterText>
                  Usage is anonymous counts, never your mail or chats.
                </SettingsFooterText>
              ) : null}
              {sharedFooter}
            </>
          ) : undefined
        }
      >
        {usage ? <UsageRow /> : null}
        {shared}
      </AboutSection>
      {children}
    </SettingsPage>
  );
}
