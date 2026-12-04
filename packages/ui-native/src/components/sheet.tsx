import { useState, type ReactNode } from "react";
import { ScrollView, View } from "react-native";

import { IconButton } from "./button.tsx";
import { EdgeFade } from "./glass.tsx";
import { Text } from "./text.tsx";

/** Height of a sheet's floating glass header row. */
export const SHEET_HEADER_HEIGHT = 68;

export type SheetProps = {
  title: string;
  /** The × at the leading edge: it closes without saving. */
  onCancel?: () => void;
  /** What VoiceOver calls the ×: Close for a sheet with nothing to discard. */
  cancelLabel?: string;
  /** The ✓ at the trailing edge, prominent: it saves and closes. */
  onDone?: () => void;
  doneLabel?: string;
  doneDisabled?: boolean;
  /** SwiftUI's `.tint` on the sheet: the × drawn in it and the ✓ filled with it. */
  tint?: string;
  /** What stands at the trailing edge in place of the ✓: a toolbar toggle ("Show all"). */
  trailing?: ReactNode;
  /** Off for content that scrolls itself (a list). */
  scrolls?: boolean;
  children: ReactNode;
};

/**
 * Shared iOS sheet chrome: floating circular Liquid Glass × and prominent ✓ flanking the centered
 * title over a smooth top `EdgeFade`, so scrolled content passes beneath and refracts through the
 * glass controls.
 */
export function Sheet({
  title,
  onCancel,
  cancelLabel = "Cancel",
  onDone,
  doneLabel = "Done",
  doneDisabled,
  tint,
  trailing,
  scrolls = true,
  children,
}: SheetProps) {
  const [side, setSide] = useState(44);
  const body = {
    paddingHorizontal: 18,
    paddingTop: SHEET_HEADER_HEIGHT + 8,
    paddingBottom: 32,
    gap: 18,
  };
  return (
    <View style={{ flex: 1 }}>
      {scrolls ? (
        <ScrollView
          keyboardDismissMode="interactive"
          scrollIndicatorInsets={{ top: SHEET_HEADER_HEIGHT }}
          contentContainerStyle={body}
        >
          {children}
        </ScrollView>
      ) : (
        <View style={{ flex: 1, paddingHorizontal: 18 }}>{children}</View>
      )}
      <View
        collapsable={false}
        pointerEvents="box-none"
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          right: 0,
          zIndex: 10,
        }}
      >
        <EdgeFade edge="top" height={SHEET_HEADER_HEIGHT + 20} strength={0.94} />
        <View
          pointerEvents="box-none"
          style={{
            flexDirection: "row",
            alignItems: "center",
            paddingHorizontal: 16,
            paddingTop: 16,
            paddingBottom: 8,
            minHeight: SHEET_HEADER_HEIGHT,
          }}
        >
          <View style={{ width: side }}>
            {onCancel ? (
              <IconButton icon="xmark" label={cancelLabel} tint={tint} onPress={onCancel} />
            ) : null}
          </View>
          <Text
            size="lg"
            weight="semibold"
            accessibilityRole="header"
            numberOfLines={1}
            style={{ flex: 1, textAlign: "center" }}
          >
            {title}
          </Text>
          {trailing ? (
            <View
              style={{ minWidth: 44, alignItems: "flex-end" }}
              onLayout={(event) => setSide(Math.max(44, event.nativeEvent.layout.width))}
            >
              {trailing}
            </View>
          ) : (
            <View style={{ width: 44 }}>
              {onDone ? (
                <IconButton
                  icon="checkmark"
                  label={doneLabel}
                  variant="glass-prominent"
                  tint={tint}
                  disabled={doneDisabled}
                  onPress={onDone}
                />
              ) : null}
            </View>
          )}
        </View>
      </View>
    </View>
  );
}
