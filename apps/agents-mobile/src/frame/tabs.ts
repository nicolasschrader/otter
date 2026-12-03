import type { IconName } from "@otter/ui-native/components/icon";
import type { Href } from "expo-router";

export type Tab = "chats" | "scheduled" | "drive" | "settings";

export const TABS: readonly { id: Tab; name: string; icon: IconName; href: Href }[] = [
  { id: "chats", name: "Chats", icon: "bubble.left.and.bubble.right.fill", href: "/" },
  { id: "scheduled", name: "Scheduled", icon: "clock.fill", href: "/scheduled" },
  { id: "drive", name: "Drive", icon: "folder.fill", href: "/drive" },
  { id: "settings", name: "Settings", icon: "gearshape.fill", href: "/settings" },
];
