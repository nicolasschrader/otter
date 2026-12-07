import { useReduceTransparency } from "@otter/ui-native/accessibility";
import { Icon } from "@otter/ui-native/components/icon";
import { Text } from "@otter/ui-native/components/text";
import { alpha, useTheme } from "@otter/ui-native/theme";
import { useEffect, useLayoutEffect, type ComponentRef } from "react";
import { Keyboard, StyleSheet, type KeyboardEvent, type View } from "react-native";
import Animated, {
  Extrapolation,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { FullWindowOverlay } from "react-native-screens";
import { scheduleOnRN } from "react-native-worklets";
import { create } from "zustand";

import { AgentAvatar } from "../agents/agent-avatar.tsx";
import { KeyboardDock } from "./keyboard-dock.tsx";

export const ASK_OPEN_DURATION = 300;

type Bounds = { x: number; y: number; width: number; height: number };
type AskMorph = { chatId: string; from: Bounds; label: string };
type Target = {
  bounds: Bounds;
  model: { agent: string | null; gatewayAgent: string | null } | null;
};
type Completed = "pill" | "screen";

const idle = { morph: null, target: null, completed: null };
export const useAskMorph = create<{
  morph: AskMorph | null;
  target: Target | null;
  completed: Completed | null;
}>(() => idle);

export function measurePill(
  view: ComponentRef<typeof View>,
  complete: (bounds: Bounds | null) => void,
): void {
  view.measureInWindow((x, y, width, height) =>
    complete(width > 0 && height > 0 ? { x, y, width, height } : null),
  );
}

export function startAskMorph(chatId: string, from: Bounds, label: string): void {
  useAskMorph.setState({ ...idle, morph: { chatId, from, label } });
}

export function setAskMorphTarget(morph: AskMorph, target: Target): boolean {
  const opening = useAskMorph.getState();
  if (opening.morph !== morph || opening.target) return false;
  useAskMorph.setState({ target });
  return true;
}

function finishAskMorph(morph: AskMorph, part?: Completed): void {
  const opening = useAskMorph.getState();
  if (opening.morph !== morph) return;
  // Keep the replica over the live field until both the pill and the native push have settled.
  if (!part || !opening.target || (opening.completed && opening.completed !== part))
    useAskMorph.setState(idle);
  else useAskMorph.setState({ completed: part });
}

export function finishAskPush(chatId: string): void {
  const morph = useAskMorph.getState().morph;
  if (morph && morph.chatId === chatId) finishAskMorph(morph, "screen");
}

export function AskMorphOverlay() {
  const morph = useAskMorph((s) => s.morph);
  const target = useAskMorph((s) => s.target);
  return morph ? <MovingPill morph={morph} target={target} /> : null;
}

function MovingPill({ morph, target }: { morph: AskMorph; target: Target | null }) {
  const theme = useTheme();
  const reduceTransparency = useReduceTransparency();
  const progress = useSharedValue(0);
  const settleWithoutKeyboard = useSharedValue(0);
  const { from, label } = morph;
  const to = target?.bounds ?? from;

  useEffect(() => {
    // Let navigation recover if the route changes or the composer can't be measured.
    const timeout = setTimeout(() => finishAskMorph(morph), 1100);
    return () => clearTimeout(timeout);
  }, [morph]);

  useLayoutEffect(() => {
    if (!target) return;
    let shapeStarted = false;
    let shapeFinished = false;
    let positionFinished = false;
    const complete = () => {
      if (shapeFinished && positionFinished) finishAskMorph(morph, "pill");
    };
    const didShape = () => {
      shapeFinished = true;
      complete();
    };
    const didPosition = () => {
      positionFinished = true;
      complete();
    };
    const finishShape = (ms: number) => {
      if (shapeStarted) return;
      shapeStarted = true;
      progress.set(
        withTiming(1, { duration: ms }, (finished) => {
          if (finished) scheduleOnRN(didShape);
        }),
      );
    };
    // Respond to the tap while iOS prepares the keyboard. Complete the reshape as it rises.
    progress.set(withTiming(0.18, { duration: 120 }));

    // With a hardware keyboard there is nothing to pick up the pill.
    const fallback = setTimeout(() => {
      finishShape(160);
      settleWithoutKeyboard.set(
        withTiming(1, { duration: 160 }, (finished) => {
          if (finished) scheduleOnRN(didPosition);
        }),
      );
    }, 350);
    const reachesPill = ({ endCoordinates }: KeyboardEvent) =>
      endCoordinates.screenY < from.y + from.height;
    const willShow = Keyboard.addListener("keyboardWillShow", (event) => {
      if (!reachesPill(event)) return;
      clearTimeout(fallback);
      finishShape(230);
    });
    const didShow = Keyboard.addListener("keyboardDidShow", (event) => {
      if (!reachesPill(event)) return;
      clearTimeout(fallback);
      finishShape(160);
      didPosition();
    });
    return () => {
      clearTimeout(fallback);
      willShow.remove();
      didShow.remove();
    };
  }, [from, morph, progress, settleWithoutKeyboard, target]);

  const position = useAnimatedStyle(() => {
    const t = progress.get();
    return {
      left: from.x + (to.x - from.x) * t,
      top: from.y + (to.y - from.y) * settleWithoutKeyboard.get(),
      width: from.width + (to.width - from.width) * t,
      height: from.height + (to.height - from.height) * t,
    };
  });
  const ask = useAnimatedStyle(() => ({
    opacity: interpolate(progress.get(), [0.18, 0.47], [1, 0], Extrapolation.CLAMP),
  }));
  const message = useAnimatedStyle(() => ({
    opacity: interpolate(progress.get(), [0.44, 0.92], [0, 1], Extrapolation.CLAMP),
  }));

  return (
    <FullWindowOverlay>
      <KeyboardDock
        pointerEvents="none"
        style={StyleSheet.absoluteFill}
        clearance={Math.max(0, to.y - from.y)}
      >
        <Animated.View
          pointerEvents="none"
          accessibilityElementsHidden
          style={[
            {
              position: "absolute",
              justifyContent: "center",
              borderRadius: 9999,
              borderCurve: "continuous",
              backgroundColor:
                theme.scheme === "light" && !reduceTransparency
                  ? theme.colors.secondary
                  : theme.colors.card,
              borderColor: alpha(theme.colors.foreground, 0.12),
              borderWidth: StyleSheet.hairlineWidth,
            },
            position,
          ]}
        >
          <Animated.View style={[{ position: "absolute", left: 19, right: 49 }, ask]}>
            <Text size="base" color="mutedForeground" numberOfLines={1}>
              {label}
            </Text>
          </Animated.View>
          <Animated.View
            style={[
              {
                position: "absolute",
                right: 5,
                width: 38,
                height: 38,
                borderRadius: 19,
                backgroundColor: theme.colors.foreground,
                alignItems: "center",
                justifyContent: "center",
              },
              ask,
            ]}
          >
            <Icon name="square.and.pencil" size={16} weight="semibold" color="canvas" />
          </Animated.View>
          <Animated.View style={[{ position: "absolute", left: 16 }, message]}>
            <Text size="base" color="mutedForeground" numberOfLines={1}>
              Message
            </Text>
          </Animated.View>
          {target?.model ? (
            <Animated.View
              style={[
                {
                  position: "absolute",
                  right: 12,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 4,
                },
                message,
              ]}
            >
              <AgentAvatar {...target.model} size={18} />
              <Icon
                name="chevron.up.chevron.down"
                size={9}
                weight="semibold"
                color="mutedForeground"
              />
            </Animated.View>
          ) : null}
        </Animated.View>
      </KeyboardDock>
    </FullWindowOverlay>
  );
}
