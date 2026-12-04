import type { ReactNode } from "react";
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import Animated, {
  FadeIn,
  FadeOut,
  withSpring,
  type EntryExitAnimationFunction,
} from "react-native-reanimated";

import { alpha, useTheme } from "../theme.ts";
import { Glass } from "./glass.tsx";
import { Text } from "./text.tsx";

const SPRING = { duration: 320, dampingRatio: 0.84 };

/**
 * Scales cleanly from the anchor without animating `opacity` to 0 on the `<Glass>` ancestor
 * (UIKit drops `UIGlassEffect` when ancestor opacity approaches 0).
 */
const popIn: EntryExitAnimationFunction = () => {
  "worklet";
  return {
    initialValues: { transform: [{ scale: 0.72 }] },
    animations: { transform: [{ scale: withSpring(1, SPRING) }] },
  };
};

const popOut: EntryExitAnimationFunction = () => {
  "worklet";
  return {
    initialValues: { transform: [{ scale: 1 }] },
    animations: { transform: [{ scale: withSpring(0.76, { duration: 180, dampingRatio: 0.9 }) }] },
  };
};

/**
 * Shared floating Liquid Glass popover overlay anchored above the bottom dock (used for tab
 * recents, agent switcher, drafts, mailbox picker and folder picker across both iPhone apps).
 */
export function GlassPopover({
  visible,
  bottom,
  align = "left",
  scrim = true,
  onClose,
  children,
}: {
  visible: boolean;
  bottom: number;
  align?: "left" | "center" | "right";
  scrim?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const theme = useTheme();
  const alignItems = align === "left" ? "flex-start" : align === "right" ? "flex-end" : "center";
  const transformOrigin =
    align === "left" ? "bottom left" : align === "right" ? "bottom right" : "bottom center";
  const scrimColor = theme.scheme === "dark" ? "#00000042" : "#00000018";

  return (
    <View pointerEvents={visible ? "auto" : "none"} style={StyleSheet.absoluteFill}>
      {visible ? (
        <Animated.View
          entering={FadeIn.duration(160)}
          exiting={FadeOut.duration(140)}
          style={StyleSheet.absoluteFill}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Close"
            onPress={onClose}
            style={[StyleSheet.absoluteFill, scrim && { backgroundColor: scrimColor }]}
          />
        </Animated.View>
      ) : null}
      {visible ? (
        <Animated.View
          accessibilityViewIsModal
          entering={popIn}
          exiting={popOut}
          pointerEvents="box-none"
          style={[styles.anchor, { bottom, alignItems, transformOrigin }]}
        >
          {children}
        </Animated.View>
      ) : null}
    </View>
  );
}

/** A floating Liquid Glass menu/popover card with continuous 24pt corners. */
export function GlassCard({
  radius = 24,
  style,
  children,
}: {
  radius?: number;
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
}) {
  return (
    <Glass shape={{ radius }} style={[styles.card, style]}>
      {children}
    </Glass>
  );
}

/** A single pressable row inside a `GlassCard`. */
export function GlassCardRow({
  title,
  detail,
  leading,
  trailing,
  count,
  dot,
  selected = false,
  indent = 0,
  compact = false,
  onPress,
}: {
  title: string;
  detail?: string;
  leading: ReactNode;
  trailing?: ReactNode;
  count?: number;
  dot?: boolean;
  selected?: boolean;
  indent?: number;
  compact?: boolean;
  onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={detail ? `${title}, ${detail}` : title}
      accessibilityValue={count ? { text: `${count}` } : undefined}
      accessibilityState={{ selected }}
      onPress={onPress}
      style={({ pressed }) => [
        compact ? styles.compactRow : styles.row,
        { paddingLeft: (compact ? 10 : 12) + indent * 20 },
        (selected || pressed) && {
          backgroundColor: alpha(theme.colors.foreground, pressed ? 0.11 : 0.08),
        },
      ]}
    >
      {leading}
      <View style={{ flex: 1 }}>
        <Text
          size={compact || detail ? "md" : "lg"}
          weight={detail && selected ? "semibold" : "regular"}
          numberOfLines={1}
        >
          {title}
        </Text>
        {detail ? (
          <Text size="xs" color="mutedForeground" numberOfLines={1}>
            {detail}
          </Text>
        ) : null}
      </View>
      {count ? (
        <Text size="body" weight="medium" color="mutedForeground" tabular>
          {count}
        </Text>
      ) : null}
      {dot ? <View style={[styles.dot, { backgroundColor: theme.colors.primary }]} /> : null}
      {trailing}
    </Pressable>
  );
}

export function GlassCardDivider() {
  const theme = useTheme();
  return (
    <View
      style={[
        styles.divider,
        { backgroundColor: alpha(theme.colors.foreground, theme.scheme === "dark" ? 0.12 : 0.1) },
      ]}
    />
  );
}

const styles = StyleSheet.create({
  anchor: {
    position: "absolute",
    left: 16,
    right: 16,
  },
  card: {
    padding: 8,
    gap: 2,
    overflow: "hidden",
  },
  row: {
    minHeight: 46,
    borderRadius: 14,
    borderCurve: "continuous",
    flexDirection: "row",
    alignItems: "center",
    paddingRight: 12,
    paddingVertical: 8,
    gap: 12,
  },
  compactRow: {
    minHeight: 38,
    borderRadius: 12,
    borderCurve: "continuous",
    flexDirection: "row",
    alignItems: "center",
    paddingRight: 12,
    paddingVertical: 6,
    gap: 10,
  },
  dot: { width: 7, height: 7, borderRadius: 4 },
  divider: { height: StyleSheet.hairlineWidth, marginHorizontal: 10, marginVertical: 4 },
});
