import { LicensesScreen, type License } from "@otter/mobile/settings/licenses";
import { Stack } from "expo-router";

const load = () => import("../../settings/licenses.json").then((m) => m.default as License[]);

export default function Licenses() {
  return (
    <>
      <Stack.Screen options={{ title: "Open-source licenses" }} />
      <LicensesScreen load={load} />
    </>
  );
}
