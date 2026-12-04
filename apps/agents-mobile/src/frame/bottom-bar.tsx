import { useAgentProviders } from "@otter/client/agents/agent-providers";
import { scheduledSummary, useScheduledTasks } from "@otter/client/agents/agent-scheduled";
import { unreadChats } from "@otter/client/agents/chat-list";
import { useChats } from "@otter/client/agents/chat-store";
import {
  DockPill,
  FLOATING_BAR_HEIGHT,
  FLOATING_TABS_HEIGHT,
  FloatingBar,
  type LiquidTabItem,
} from "@otter/ui-native/components/floating-bar";
import { Icon } from "@otter/ui-native/components/icon";
import { Text } from "@otter/ui-native/components/text";
import { haptics } from "@otter/ui-native/haptics";
import { useTheme } from "@otter/ui-native/theme";
import { router } from "expo-router";
import { Pressable } from "react-native";

import { AgentAvatar } from "../agents/agent-avatar.tsx";
import { showCard } from "./frame-store.ts";
import { useAsk } from "./navigation.ts";
import { TABS, type Tab } from "./tabs.ts";

export const TABS_HEIGHT = FLOATING_TABS_HEIGHT;
export const BAR_HEIGHT = FLOATING_BAR_HEIGHT;

/** What the tabs show: how many chats are unread or wait on you, and "!" while a task fails. */
function useBadges(): Partial<Record<Tab, string>> {
  const unread = useChats((s) => unreadChats(s).size);
  const failing = scheduledSummary(useScheduledTasks().data ?? []).failing;
  return { chats: unread > 0 ? String(unread) : undefined, scheduled: failing ? "!" : undefined };
}

/**
 * Floating Liquid Glass ask bar above the frameless native Liquid Glass tab bar.
 */
export function BottomBar({ tab, hidden }: { tab: Tab; hidden: boolean }) {
  const badges = useBadges();
  const items: LiquidTabItem[] = TABS.map((t) => ({
    id: t.id,
    label: t.name,
    icon: t.icon,
    activeIcon: t.activeIcon,
    badge: badges[t.id],
    badgeVariant: t.id === "scheduled" ? "destructive" : "primary",
    onPress: () => router.navigate(t.href),
    onLongPress: () => showCard({ kind: "recents", tab: t.id }),
  }));

  return <FloatingBar pill={<AskBar />} tabs={items} selectedId={tab} hidden={hidden} />;
}

/**
 * The floating composer pill over the tabs: the agent a new chat goes to (tap to choose another),
 * the words to ask it, and New chat (touch and hold for drafts).
 */
function AskBar() {
  const theme = useTheme();
  const ask = useAsk();
  const state = useAgentProviders().data;
  const agent = state?.providers.find((p) => p.id === state.selected);
  const words = agent ? `Ask ${agent.name}` : "New chat";
  return (
    <DockPill>
      <Pressable
        onPress={() => showCard({ kind: "agents" })}
        accessibilityRole="button"
        accessibilityLabel={`Agent, ${agent?.name ?? "none"}`}
        accessibilityHint="Chooses the agent new chats go to"
        style={{ width: 38, height: 38, alignItems: "center", justifyContent: "center" }}
      >
        {agent ? (
          <AgentAvatar agent={agent.id} size={28} />
        ) : (
          <Icon name="person.crop.circle" size={22} color="mutedForeground" />
        )}
      </Pressable>
      <Pressable
        onPress={ask}
        accessibilityRole="button"
        accessibilityLabel={words}
        testID="New chat"
        style={{ flex: 1, minHeight: 38, justifyContent: "center", paddingLeft: 6 }}
      >
        <Text size="base" color="mutedForeground" numberOfLines={1}>
          {words}
        </Text>
      </Pressable>
      <Pressable
        onPress={ask}
        onLongPress={() => {
          haptics.impact();
          showCard({ kind: "drafts" });
        }}
        delayLongPress={400}
        accessibilityRole="button"
        accessibilityLabel="Write a new chat"
        accessibilityActions={[{ name: "activate" }, { name: "drafts", label: "Drafts" }]}
        onAccessibilityAction={(event) =>
          event.nativeEvent.actionName === "drafts" ? showCard({ kind: "drafts" }) : ask()
        }
        style={{
          width: 38,
          height: 38,
          borderRadius: 19,
          backgroundColor: theme.colors.foreground,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <Icon name="square.and.pencil" size={16} weight="semibold" color="canvas" />
      </Pressable>
    </DockPill>
  );
}
