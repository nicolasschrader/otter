import {
  getSyncedPreference,
  onSyncedPreferenceChange,
  setSyncedPreference,
} from "@otter/client/preferences";
import { chooseUsage, useUsageChoice } from "@otter/client/usage";
import { PickerRow } from "@otter/ui-native/components/picker-row";
import {
  SettingsRow,
  SettingsSection,
  SettingsSwitchRow,
} from "@otter/ui-native/components/settings";
import { setSchemePreference } from "@otter/ui-native/theme";
import { useSyncExternalStore, type ReactNode } from "react";
import { Alert, Linking } from "react-native";

import { useVersionRow } from "../updates.ts";

type Scheme = "system" | "light" | "dark";

const SCHEME_KEY = "otter:theme-source";

const SCHEMES: { value: Scheme; label: string }[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

function scheme(): Scheme {
  const value = getSyncedPreference(SCHEME_KEY);
  return value === "light" || value === "dark" ? value : "system";
}

/** Wears the account's color scheme (the Mac's and the web's too) now and whenever it changes. */
export function followColorScheme(): () => void {
  setSchemePreference(scheme());
  return onSyncedPreferenceChange((key) => {
    if (key === SCHEME_KEY) setSchemePreference(scheme());
  });
}

const subscribeScheme = (listener: () => void) =>
  onSyncedPreferenceChange((key) => key === SCHEME_KEY && listener());

export function ColorSchemeRow() {
  const value = useSyncExternalStore(subscribeScheme, scheme);
  return (
    <PickerRow
      title="Color scheme"
      icon="circle.lefthalf.filled"
      value={value}
      options={SCHEMES}
      onChange={(next) => setSyncedPreference(SCHEME_KEY, next)}
    />
  );
}

export function UsageRow() {
  const usage = useUsageChoice();
  return (
    <SettingsSwitchRow
      icon="chart.bar"
      title="Share anonymous usage"
      value={usage === true}
      onValueChange={(value) =>
        void chooseUsage(value, "settings").catch((error: unknown) =>
          Alert.alert("Couldn't save", error instanceof Error ? error.message : String(error)),
        )
      }
    />
  );
}

/** Version, what the app shares (`children`: switches, explained in `footer`), the policies, licenses. */
export function AboutSection({
  onLicenses,
  footer,
  children,
}: {
  onLicenses: () => void;
  footer?: ReactNode;
  children?: ReactNode;
}) {
  const version = useVersionRow();
  return (
    <SettingsSection title="About" footer={footer}>
      <SettingsRow title="Version" icon="info.circle" chevron={false} {...version} />
      {children}
      <SettingsRow
        title="Privacy policy"
        icon="hand.raised"
        onPress={() => void Linking.openURL("https://otterware.app/mail/privacy")}
      />
      <SettingsRow
        title="Terms"
        icon="doc.text"
        onPress={() => void Linking.openURL("https://otterware.app/mail/terms")}
      />
      <SettingsRow title="Open-source licenses" icon="doc.plaintext" onPress={onLicenses} />
    </SettingsSection>
  );
}
