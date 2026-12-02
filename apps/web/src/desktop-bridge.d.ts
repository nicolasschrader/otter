import type { DesktopBridge } from "@otter/contracts";

declare global {
  const __APP_VERSION__: string;
  const __DEMO__: boolean;
  const __DEV_DEMO__: boolean;
  const __ERROR_REPORTS__: boolean;
  const __USAGE_KEY__: string;
  const __USAGE_HOST__: string;

  interface Window {
    desktopBridge: DesktopBridge;
  }
}
