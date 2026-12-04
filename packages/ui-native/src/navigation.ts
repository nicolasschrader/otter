import { typeStyle, useTheme } from "./theme.ts";

/**
 * Shared native-stack screen options for both iPhone apps: transparent header so content scrolls
 * full-bleed beneath the native iOS Liquid Glass back/toolbar pills with UIKit's scroll-edge
 * effect, Inter headline title, and minimal back chevron.
 */
export function useGlassStackOptions() {
  const theme = useTheme();
  const title = typeStyle(theme, "lg", "semibold");
  return {
    title: "",
    headerTintColor: theme.colors.foreground,
    headerTransparent: true,
    headerStyle: { backgroundColor: "transparent" },
    headerShadowVisible: false,
    headerTitleStyle: {
      fontFamily: title.fontFamily,
      fontSize: title.fontSize,
      fontWeight: "600" as const,
      color: theme.colors.foreground,
    },
    headerBackButtonDisplayMode: "minimal" as const,
    contentStyle: { backgroundColor: theme.colors.canvas },
  };
}

/** A native iOS sheet from the bottom with grabber and no opaque header bar. */
export const glassSheetOptions = (detents: number[] = [1]) => ({
  presentation: "formSheet" as const,
  sheetAllowedDetents: detents,
  sheetGrabberVisible: true,
  headerShown: false,
});

/** A full-screen modal cover over everything. */
export const glassCoverOptions = {
  presentation: "fullScreenModal" as const,
  headerShown: false,
};
