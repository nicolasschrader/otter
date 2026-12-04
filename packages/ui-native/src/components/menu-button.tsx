import {
  Button,
  Divider,
  Host,
  Menu,
  Picker,
  RNHostView,
  Text as SwiftText,
} from "@expo/ui/swift-ui";
import {
  accessibilityLabel as label,
  disabled,
  pickerStyle,
  tag,
  tint,
} from "@expo/ui/swift-ui/modifiers";
import { Fragment, type ReactElement, type ReactNode } from "react";
import { View } from "react-native";

import { useTheme } from "../theme.ts";
import type { IconName } from "./icon.tsx";

export type MenuAction = {
  title: string;
  icon?: IconName;
  selected?: boolean;
  destructive?: boolean;
  disabled?: boolean;
  onPress: () => void;
};

/** Native SwiftUI system menu triggered by any React Native view (e.g. a Liquid Glass button or chip). */
export function MenuButton({
  sections,
  accessibilityLabel,
  children,
}: {
  sections: MenuAction[][];
  accessibilityLabel: string;
  children: ReactElement;
}) {
  const theme = useTheme();
  return (
    <Host matchContents colorScheme={theme.scheme}>
      <Menu
        label={
          <RNHostView matchContents>
            <View pointerEvents="none">{children}</View>
          </RNHostView>
        }
        modifiers={[tint(theme.colors.primary), label(accessibilityLabel)]}
      >
        {sections
          .filter((section) => section.length > 0)
          .map((section, index) => (
            <Fragment key={section[0]?.title}>
              {index > 0 ? <Divider /> : null}
              {section.map((action) => (
                <Button
                  key={action.title}
                  label={action.title}
                  systemImage={action.selected ? "checkmark" : action.icon}
                  role={action.destructive ? "destructive" : "default"}
                  modifiers={[disabled(Boolean(action.disabled))]}
                  onPress={action.onPress}
                />
              ))}
            </Fragment>
          ))}
      </Menu>
    </Host>
  );
}

/** A glass chip that opens a native SwiftUI inline-picker menu with checkmark selection. */
export function ChipMenu({
  title,
  chip,
  value,
  options,
  onChange,
}: {
  title: string;
  chip: ReactNode;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
}) {
  const theme = useTheme();
  return (
    <Host matchContents colorScheme={theme.scheme}>
      <Menu
        label={
          <RNHostView matchContents>
            <View pointerEvents="none">{chip}</View>
          </RNHostView>
        }
      >
        <Picker
          label={title}
          selection={value}
          onSelectionChange={(next: string) => onChange(next)}
          modifiers={[pickerStyle("inline")]}
        >
          {options.map((o) => (
            <SwiftText key={o.value} modifiers={[tag(o.value)]}>
              {o.label}
            </SwiftText>
          ))}
        </Picker>
      </Menu>
    </Host>
  );
}
