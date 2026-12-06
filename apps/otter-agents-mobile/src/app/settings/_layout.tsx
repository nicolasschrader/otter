import { Stack } from "expo-router";

import { useStackOptions } from "../../frame/stack-options.ts";

export const unstable_settings = { anchor: "index" };

export default function SettingsStack() {
  const stack = useStackOptions();
  return <Stack screenOptions={stack} />;
}
