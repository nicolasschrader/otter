import { sheet } from "../../../frame/stack-options.ts";
import { TabStack } from "../../../frame/tab-stack.tsx";

export const unstable_settings = { anchor: "drive/index" };

export default function DriveStack() {
  return <TabStack tab="drive" root="drive/index" presented={{ "drive/share": sheet([0.7, 1]) }} />;
}
