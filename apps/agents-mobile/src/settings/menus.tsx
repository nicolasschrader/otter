import {
  Button,
  ConfirmationDialog,
  Host,
  Menu,
  RNHostView,
  Text as SwiftText,
} from "@expo/ui/swift-ui";
import { accessibilityLabel as label, tint } from "@expo/ui/swift-ui/modifiers";
import type { IconName } from "@otter/ui-native/components/icon";
import { useTheme } from "@otter/ui-native/theme";
import { useState, type ReactElement } from "react";

export type MenuAction = {
  title: string;
  icon?: IconName;
  destructive?: boolean;
  onPress: () => void;
};

/** What's drawn (a row, a picture) opening the system's menu of `actions` when tapped. */
export function MenuButton({
  actions,
  accessibilityLabel,
  children,
}: {
  actions: MenuAction[];
  accessibilityLabel: string;
  children: ReactElement;
}) {
  const theme = useTheme();
  return (
    <Host matchContents colorScheme={theme.scheme}>
      <Menu
        label={<RNHostView matchContents>{children}</RNHostView>}
        modifiers={[tint(theme.colors.foreground), label(accessibilityLabel)]}
      >
        {actions.map((a) => (
          <Button
            key={a.title}
            label={a.title}
            systemImage={a.icon}
            role={a.destructive ? "destructive" : "default"}
            onPress={a.onPress}
          />
        ))}
      </Menu>
    </Host>
  );
}

/**
 * SwiftUI's `confirmationDialog`, shown from what's drawn (`children`, given a way to present it):
 * its title, message and one destructive action, anchored to it.
 */
export function Confirmation({
  title,
  message,
  action,
  onConfirm,
  children,
}: {
  title: string;
  message: string;
  action: string;
  onConfirm: () => void;
  children: (present: () => void) => ReactElement;
}) {
  const theme = useTheme();
  const [presented, setPresented] = useState(false);
  return (
    <Host matchContents={{ vertical: true }} colorScheme={theme.scheme}>
      <ConfirmationDialog
        title={title}
        titleVisibility="visible"
        isPresented={presented}
        onIsPresentedChange={setPresented}
      >
        <ConfirmationDialog.Trigger>
          <RNHostView matchContents={{ vertical: true }}>
            {children(() => setPresented(true))}
          </RNHostView>
        </ConfirmationDialog.Trigger>
        <ConfirmationDialog.Actions>
          <Button label={action} role="destructive" onPress={onConfirm} />
        </ConfirmationDialog.Actions>
        <ConfirmationDialog.Message>
          <SwiftText>{message}</SwiftText>
        </ConfirmationDialog.Message>
      </ConfirmationDialog>
    </Host>
  );
}
