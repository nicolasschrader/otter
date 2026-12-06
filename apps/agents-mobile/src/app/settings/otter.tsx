import { OtterAccountScreen } from "@otter/mobile/settings/otter-account";
import { Stack } from "expo-router";

export default function OtterAccount() {
  return (
    <>
      <Stack.Screen options={{ title: "Otter account" }} />
      <OtterAccountScreen />
    </>
  );
}
