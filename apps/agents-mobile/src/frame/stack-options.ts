import {
  glassCoverOptions,
  glassSheetOptions,
  useGlassStackOptions,
} from "@otter/ui-native/navigation";
import type { ComponentProps } from "react";
import type { Stack } from "expo-router";

export type ScreenOptions = Exclude<
  NonNullable<ComponentProps<typeof Stack>["screenOptions"]>,
  (...args: never[]) => unknown
>;

/**
 * Every stack's chrome: transparent Liquid Glass header so lists scroll full-bleed beneath the
 * floating back/toolbar pills, Inter headline title, minimal chevron.
 */
export function useStackOptions(): ScreenOptions {
  return useGlassStackOptions();
}

/** A native sheet from the bottom with grabber and floating glass header. */
export const sheet = (detents: number[] = [1]): ScreenOptions => glassSheetOptions(detents);

/** A screen over everything, as SwiftUI's `.fullScreenCover`: the browser. */
export const cover: ScreenOptions = glassCoverOptions;
