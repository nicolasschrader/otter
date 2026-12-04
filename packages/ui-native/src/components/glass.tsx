import {
  GlassContainer,
  GlassView,
  isGlassEffectAPIAvailable,
  isLiquidGlassAvailable,
  type GlassStyle,
} from "expo-glass-effect";
import type { ReactNode } from "react";
import { StyleSheet, View, type StyleProp, type ViewProps, type ViewStyle } from "react-native";

import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useReduceTransparency } from "../accessibility.ts";
import { alpha, useTheme } from "../theme.ts";

export type GlassShape = "capsule" | "circle" | { radius: number };

export type GlassProps = {
  shape?: GlassShape;
  /**
   * Native `UIGlassEffect` style:
   * - `"regular"`: standard frosted Liquid Glass for bars, pills, popovers and buttons.
   * - `"clear"`: high-clarity refractive lens for overlays over media/camera or a scrubbing loupe.
   * - `"none"`: clears the glass effect (can be animated natively with `animate`).
   */
  variant?: GlassStyle;
  /** Animates transitions between `variant` values natively inside UIKit. */
  animate?: boolean;
  /** Duration in seconds for native `variant` transitions. */
  animationDuration?: number;
  /** Reacts to touch, as `.glassEffect(.regular.interactive())`: for a control. */
  interactive?: boolean;
  /** A tint over the glass, as `.glassProminent` with `.tint(…)`. */
  tint?: string;
  pointerEvents?: ViewProps["pointerEvents"];
  style?: StyleProp<ViewStyle>;
  children?: ReactNode;
};

const liquidGlass = isLiquidGlassAvailable() && isGlassEffectAPIAvailable();

/**
 * Native iOS Liquid Glass (`UIVisualEffectView` + `UIGlassEffect`) in a shape.
 * Never place inside a parent that animates `opacity` to 0: UIKit drops the glass shader when
 * ancestor opacity falls near zero. With Reduce Transparency on, draws a solid surface with a
 * hairline edge, matching the system fallback.
 */
export function Glass({
  shape = "capsule",
  variant = "regular",
  animate = false,
  animationDuration,
  interactive = false,
  tint,
  pointerEvents,
  style,
  children,
}: GlassProps) {
  const theme = useTheme();
  const reduceTransparency = useReduceTransparency();
  const radius = typeof shape === "object" ? shape.radius : 9999;
  const shaped = { borderRadius: radius, borderCurve: "continuous" as const };
  if (reduceTransparency || !liquidGlass) {
    if (variant === "none") {
      return (
        <View pointerEvents={pointerEvents} style={[shaped, style]}>
          {children}
        </View>
      );
    }
    return (
      <View
        pointerEvents={pointerEvents}
        style={[
          shaped,
          {
            backgroundColor:
              tint ?? (variant === "clear" ? alpha(theme.colors.card, 0.72) : theme.colors.card),
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: alpha(theme.colors.foreground, 0.12),
          },
          style,
        ]}
      >
        {children}
      </View>
    );
  }
  const glassEffectStyle = animate
    ? {
        style: variant,
        animate: true,
        ...(animationDuration !== undefined ? { animationDuration } : {}),
      }
    : variant;
  return (
    <GlassView
      glassEffectStyle={glassEffectStyle}
      isInteractive={interactive}
      tintColor={tint}
      colorScheme={theme.scheme}
      pointerEvents={pointerEvents}
      style={[shaped, style]}
    >
      {children}
    </GlassView>
  );
}

export type GlassGroupProps = {
  /** Distance (in pt) at which adjacent `Glass` children share backdrop sampling and begin merging. */
  spacing?: number;
  pointerEvents?: ViewProps["pointerEvents"];
  style?: StyleProp<ViewStyle>;
  children?: ReactNode;
};

/**
 * Native `UIGlassContainerEffect` wrapper for sibling `Glass` controls (composer controls,
 * selection bars, search bar + close button) so UIKit shares one glass pass and merges nearby shapes.
 */
export function GlassGroup({ spacing = 10, pointerEvents, style, children }: GlassGroupProps) {
  const reduceTransparency = useReduceTransparency();
  if (reduceTransparency || !liquidGlass) {
    return (
      <View pointerEvents={pointerEvents} style={style}>
        {children}
      </View>
    );
  }
  return (
    <GlassContainer spacing={spacing} pointerEvents={pointerEvents} style={style}>
      {children}
    </GlassContainer>
  );
}

export type EdgeFadeProps = {
  edge: "top" | "bottom";
  /** Height of the fade gradient in points. */
  height: number;
  /** Peak opacity at the screen edge. */
  strength?: number;
  /**
   * Fraction of height (0–1 from the transparent end) where the fade reaches full `strength`.
   * Lower values make the canvas settle cleanly behind lower controls (like the tab row) while
   * keeping content visible behind the floating glass pill above it.
   */
  solidAt?: number;
  style?: StyleProp<ViewStyle>;
};

function rgba(hex: string, opacity: number): string {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r}, ${g}, ${b}, ${opacity})`;
}

/**
 * Smooth multi-stop edge gradient under floating Liquid Glass chrome: content stays visible behind
 * the glass controls so they can refract it, then dissolves cleanly into the canvas near the edge.
 */
export function EdgeFade({ edge, height, strength = 1, solidAt = 0.85, style }: EdgeFadeProps) {
  const theme = useTheme();
  const c = theme.colors.canvas;
  const clamped = Math.max(0.1, Math.min(1, solidAt));
  const fadeHeight = Math.round(height * clamped);
  const solidHeight = Math.max(0, height - fadeHeight);
  const direction = edge === "bottom" ? "to bottom" : "to top";
  const gradient = `linear-gradient(${direction}, ${rgba(c, 0)} 0%, ${rgba(c, 0.22 * strength)} 35%, ${rgba(c, 0.68 * strength)} 72%, ${rgba(c, strength)} 100%)`;
  return (
    <View
      pointerEvents="none"
      style={[
        {
          position: "absolute",
          left: 0,
          right: 0,
          height,
          ...(edge === "bottom" ? { bottom: 0 } : { top: 0 }),
          flexDirection: edge === "bottom" ? "column" : "column-reverse",
        },
        style,
      ]}
    >
      <View
        style={{
          height: fadeHeight,
          experimental_backgroundImage: gradient,
        }}
      />
      {solidHeight > 0 ? (
        <View style={{ height: solidHeight, backgroundColor: rgba(c, strength) }} />
      ) : null}
    </View>
  );
}

/**
 * Smooth canvas fade under a transparent native navigation bar so scrolled list rows dissolve
 * cleanly before reaching the header title and status bar while keeping the native Liquid Glass
 * toolbar buttons crisp above it.
 */
export function TopHeaderFade() {
  const insets = useSafeAreaInsets();
  return <EdgeFade edge="top" height={insets.top + 86} strength={1} solidAt={0.36} />;
}
