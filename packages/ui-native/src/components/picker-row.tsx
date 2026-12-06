import { Host, Picker, Text as SwiftText } from "@expo/ui/swift-ui";
import {
  disabled as disabledModifier,
  font,
  labelsHidden,
  pickerStyle,
  tag,
  tint,
} from "@expo/ui/swift-ui/modifiers";
import { View } from "react-native";

import { useTheme } from "../theme.ts";
import { Icon, type IconName } from "./icon.tsx";
import { SettingsCell } from "./settings.tsx";
import { Text } from "./text.tsx";

/** A settings row choosing among a few, in the system's menu, as SettingsKit.swift's menu `Picker`s. */
export function PickerRow<T extends string>({
  title,
  icon,
  value,
  options,
  onChange,
  disabled,
}: {
  title: string;
  icon?: IconName;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
  disabled?: boolean;
}) {
  const theme = useTheme();
  return (
    <View style={{ opacity: disabled ? 0.4 : 1 }}>
      <SettingsCell>
        {icon ? (
          <View style={{ width: 24, alignItems: "center" }}>
            <Icon name={icon} size={19} color="foreground" />
          </View>
        ) : null}
        <Text size="base" numberOfLines={1} style={{ flexShrink: 0 }}>
          {title}
        </Text>
        <View style={{ flex: 1 }} />
        <Host matchContents colorScheme={theme.scheme}>
          <Picker
            label={title}
            selection={value}
            onSelectionChange={(next: string) => onChange(next as T)}
            modifiers={[
              pickerStyle("menu"),
              labelsHidden(),
              tint(theme.colors.mutedForeground),
              font({ family: theme.fonts.sans, size: theme.text.base.fontSize }),
              disabledModifier(Boolean(disabled)),
            ]}
          >
            {options.map((o) => (
              <SwiftText key={o.value} modifiers={[tag(o.value)]}>
                {o.label}
              </SwiftText>
            ))}
          </Picker>
        </Host>
      </SettingsCell>
    </View>
  );
}
