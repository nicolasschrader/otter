import { useGlassStackOptions } from "@otter/ui-native/navigation";
import { Stack } from "expo-router";

export const unstable_settings = { anchor: "index" };

/** Search's own stack: a result opens in it, over the results. */
export default function SearchLayout() {
  const stackOptions = useGlassStackOptions();
  return (
    <Stack screenOptions={stackOptions}>
      <Stack.Screen name="index" options={{ headerShown: false }} />
      <Stack.Screen name="thread" />
    </Stack>
  );
}
