import { TopHeaderFade } from "@otter/ui-native/components/glass";
import { usePathname } from "expo-router";
import { createContext, use, type ReactNode } from "react";
import { View } from "react-native";

import { BAR_HEIGHT, BottomBar } from "./bottom-bar.tsx";
import { useFrame } from "./frame-store.ts";
import type { Tab } from "./tabs.ts";

const BarInset = createContext(0);

/**
 * How much of a tab's first screen the bars cover above the safe area: a list adds it to its
 * bottom inset (`contentInset`, `scrollIndicatorInsets`) so its last row clears them. 0 elsewhere.
 */
export const useBottomBarInset = () => use(BarInset);

/**
 * The first screen supplies the bottom inset. During a pop from a chat, the native stack
 * reveals the list before Expo Router updates the path. Its dock is ready under the chat
 * until `TabsFrame` takes over for tab navigation.
 */
export function TabRoot({ tab, children }: { tab: Tab; children: ReactNode }) {
  const pathname = usePathname();
  const hidden = useFrame((s) => s.hiding > 0);
  return (
    <BarInset value={hidden ? 0 : BAR_HEIGHT}>
      <View style={{ flex: 1 }}>
        {children}
        <TopHeaderFade />
        {tab === "chats" && pathname.startsWith("/agents/") ? (
          <BottomBar tab={tab} hidden={hidden} />
        ) : null}
      </View>
    </BarInset>
  );
}
