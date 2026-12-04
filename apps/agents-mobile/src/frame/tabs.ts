import type { IconName } from "@otter/ui-native/components/icon";
import type { Href } from "expo-router";

export type Tab = "chats" | "scheduled" | "drive";

export const TABS: readonly {
  id: Tab;
  name: string;
  icon: IconName;
  activeIcon: IconName;
  href: Href;
}[] = [
  {
    id: "chats",
    name: "Chats",
    icon: "bubble.left.and.bubble.right",
    activeIcon: "bubble.left.and.bubble.right.fill",
    href: "/",
  },
  {
    id: "scheduled",
    name: "Scheduled",
    icon: "clock",
    activeIcon: "clock.fill",
    href: "/scheduled",
  },
  {
    id: "drive",
    name: "Drive",
    icon: "folder",
    activeIcon: "folder.fill",
    href: "/drive",
  },
];
