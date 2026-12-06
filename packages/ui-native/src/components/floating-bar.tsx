import { requireNativeView } from "expo";
import { useEffect, useMemo, type ReactNode } from "react";
import { StyleSheet, View, type StyleProp, type ViewProps, type ViewStyle } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useTheme } from "../theme.ts";
import { Badge } from "./badge.tsx";
import { EdgeFade, Glass } from "./glass.tsx";
import type { IconName } from "./icon.tsx";

/** Height of the native Liquid Glass frameless tab row above the safe area. */
export const FLOATING_TABS_HEIGHT = 48;
/** Height of the floating glass pill above the tabs (or above the safe area when used alone). */
export const FLOATING_PILL_HEIGHT = 48;
const TOP = 8;
const GAP = 10;
const BOTTOM_PAD = 6;

/** Total height of the floating bar with tabs (pill + gap + tabs) above the safe area. */
export const FLOATING_BAR_HEIGHT = TOP + FLOATING_PILL_HEIGHT + GAP + FLOATING_TABS_HEIGHT;
/** Height of the floating bar when rendering the glass pill alone (no tab row). */
export const FLOATING_BAR_TUCKED_HEIGHT = TOP + FLOATING_PILL_HEIGHT + BOTTOM_PAD;

export type LiquidTabItem = {
  id: string;
  label: string;
  /** Outline SF Symbol when unselected. */
  icon: IconName;
  /** Filled SF Symbol when selected. */
  activeIcon?: IconName;
  badge?: string;
  /** A dot where there's nothing to count: something on the tab needs a look. */
  dot?: "primary" | "error";
  onPress: () => void;
  onLongPress?: () => void;
};

type NativeTabEvent = { nativeEvent: { index: number; id: string } };
type NativeTabItem = { id: string; label: string; icon: string; activeIcon: string };

const NativeLiquidTabControl = requireNativeView<
  ViewProps & {
    items: NativeTabItem[];
    selectedIndex: number;
    colorScheme: "light" | "dark";
    onSelect?: (event: NativeTabEvent) => void;
    onLongPress?: (event: NativeTabEvent) => void;
  }
>("OtterMobile", "LiquidTabControlView");

/**
 * Shared floating bottom bar for both iPhone apps: a smooth edge fade so scrolling content stays
 * visible and refracts through the full Liquid Glass pill, with an optional frameless native
 * Liquid Glass tab row underneath (Agents has 3 tabs; Mail renders the pill alone). Slides cleanly
 * off-screen via `translateY` when `hidden` (never animating `<Glass>` opacity).
 */
export function FloatingBar({
  pill,
  tabs,
  selectedId,
  hidden = false,
}: {
  pill: ReactNode;
  /** Omit to render only the floating glass pill (e.g. Otter Mail). */
  tabs?: readonly LiquidTabItem[];
  selectedId?: string;
  /** Slides the entire dock off-screen (e.g. during multi-select). */
  hidden?: boolean;
}) {
  const insets = useSafeAreaInsets();
  const hasTabs = Boolean(tabs && tabs.length > 0);
  const barHeight = hasTabs ? FLOATING_BAR_HEIGHT : FLOATING_BAR_TUCKED_HEIGHT;
  const shown = useSharedValue(hidden ? 0 : 1);
  const offscreen = barHeight + insets.bottom + 24;

  useEffect(() => {
    shown.set(withSpring(hidden ? 0 : 1, { duration: 300, dampingRatio: 0.88 }));
  }, [hidden, shown]);

  const dockStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: (1 - shown.get()) * offscreen }],
  }));

  const fadeHeight = insets.bottom + barHeight + 28;
  // Dissolve cleanly into canvas behind the tab row (or bottom edge), keeping content refracting through the pill.
  const solidAt = hasTabs ? 0.52 : 0.88;

  return (
    <Animated.View
      pointerEvents={hidden ? "none" : "box-none"}
      style={[
        {
          position: "absolute",
          left: 0,
          right: 0,
          bottom: 0,
          paddingTop: TOP,
          paddingBottom: insets.bottom + (hasTabs ? 0 : BOTTOM_PAD),
        },
        dockStyle,
      ]}
    >
      <EdgeFade edge="bottom" height={fadeHeight} strength={1} solidAt={solidAt} />
      <View style={{ paddingHorizontal: 16, zIndex: 2 }}>{pill}</View>
      {hasTabs && tabs ? (
        <View style={{ paddingTop: GAP, zIndex: 3 }}>
          <LiquidTabRow items={tabs} selectedId={selectedId ?? tabs[0]!.id} />
        </View>
      ) : null}
    </Animated.View>
  );
}

/** The floating Liquid Glass action / search / composer capsule. */
export function DockPill({
  interactive = true,
  style,
  children,
}: {
  interactive?: boolean;
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
}) {
  return (
    <Glass
      interactive={interactive}
      style={[
        {
          minHeight: FLOATING_PILL_HEIGHT,
          flexDirection: "row",
          alignItems: "center",
          gap: 4,
          padding: 5,
        },
        style,
      ]}
    >
      {children}
    </Glass>
  );
}

/**
 * Frameless native UIKit Liquid Glass tab row (`LiquidTabControlView`): zero background track at
 * rest, a subtle pill behind only the active icon, and a real iOS 26/27 `UIGlassEffect(.clear)`
 * loupe driven by a 120Hz native UIKit spring on touch, tap, and scrub.
 */
export function LiquidTabRow({
  items,
  selectedId,
}: {
  items: readonly LiquidTabItem[];
  selectedId: string;
}) {
  const theme = useTheme();
  const selectedIndex = Math.max(
    0,
    items.findIndex((item) => item.id === selectedId),
  );
  const nativeItems = useMemo<NativeTabItem[]>(
    () =>
      items.map((item) => ({
        id: item.id,
        label: item.label,
        icon: item.icon,
        activeIcon: item.activeIcon ?? item.icon,
      })),
    [items],
  );

  return (
    <View style={styles.row}>
      <NativeLiquidTabControl
        items={nativeItems}
        selectedIndex={selectedIndex}
        colorScheme={theme.scheme}
        style={styles.control}
        onSelect={({ nativeEvent }) => {
          items[nativeEvent.index]?.onPress();
        }}
        onLongPress={({ nativeEvent }) => {
          items[nativeEvent.index]?.onLongPress?.();
        }}
      />
      <View pointerEvents="none" style={styles.badges}>
        {items.map((item) => (
          <View key={item.id} style={styles.badgeCell}>
            {item.badge ? (
              <View style={styles.badge}>
                <Badge>{item.badge}</Badge>
              </View>
            ) : item.dot ? (
              <View style={[styles.dot, { backgroundColor: theme.colors[item.dot] }]} />
            ) : null}
          </View>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    height: FLOATING_TABS_HEIGHT,
    marginHorizontal: 20,
    justifyContent: "center",
  },
  control: {
    width: "100%",
    height: FLOATING_TABS_HEIGHT,
  },
  badges: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    flexDirection: "row",
  },
  badgeCell: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  badge: { position: "absolute", top: 4, transform: [{ translateX: 16 }] },
  dot: {
    position: "absolute",
    top: 11,
    transform: [{ translateX: 11 }],
    width: 8,
    height: 8,
    borderRadius: 4,
  },
});
