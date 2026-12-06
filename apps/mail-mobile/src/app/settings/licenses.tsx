import { LicensesScreen, type License } from "@otter/mobile/settings/licenses";

const load = () => import("../../settings/licenses.json").then((m) => m.default as License[]);

export default function Licenses() {
  return <LicensesScreen load={load} />;
}
