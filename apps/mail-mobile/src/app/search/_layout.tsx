import { useTheme } from "@otter/ui-native/theme";
import { Stack } from "expo-router";

export const unstable_settings = { anchor: "index" };

/** Search's own stack: a result opens in it, over the results (HomeView.swift's search). */
export default function SearchLayout() {
  const theme = useTheme();
  return (
    <Stack
      screenOptions={{
        headerTintColor: theme.colors.foreground,
        headerStyle: { backgroundColor: theme.colors.canvas },
        contentStyle: { backgroundColor: theme.colors.canvas },
      }}
    >
      <Stack.Screen name="index" options={{ headerShown: false }} />
      <Stack.Screen name="thread" />
    </Stack>
  );
}
