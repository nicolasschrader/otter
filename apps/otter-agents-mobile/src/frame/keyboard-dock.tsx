import { requireNativeView } from "expo";
import type { ViewProps } from "react-native";

/** The same native keyboard guide positions the live composer and its opening transition. */
export const KeyboardDock = requireNativeView<ViewProps & { clearance?: number }>(
  "OtterMobile",
  "KeyboardDockView",
);
