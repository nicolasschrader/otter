import { browserActivity, hasLiveBrowser } from "@otter/client/agents/agent-browser";
import { useChats } from "@otter/client/agents/chat-store";
import { useIsFocused } from "expo-router";
import { useEffect, useState } from "react";
import { AppState } from "react-native";
import { useShallow } from "zustand/react/shallow";

import { FAKE } from "../core.ts";
import { useChatAgent } from "./chat-agent.ts";

export function useBrowserSource(chatId: string) {
  const { convo, provider, id, label } = useChatAgent(chatId);
  const scripted = FAKE && provider?.kind === "openclaw" && !provider.liveBrowser;
  const { steps, done } = useChats(
    useShallow((s) => {
      const turns = s.conversations.find((c) => c.id === chatId)?.turns ?? [];
      if (scripted) {
        const count = turns.reduce(
          (total, turn) =>
            total +
            (turn.items ?? []).filter((item) => item.kind === "step" && item.step.kind === "web")
              .length,
          0,
        );
        return { steps: count, done: count };
      }
      return browserActivity(turns);
    }),
  );
  const running = useChats((s) => Boolean(s.runs[chatId]));
  const activity = steps + done;
  return {
    provider: provider?.liveBrowser ? id : null,
    sessionId: activity > 0 ? convo?.sessionId : undefined,
    activity,
    browsing: running && steps > done,
    demo: scripted && activity > 0,
    label,
  };
}

export function useBrowserVisible() {
  const focused = useIsFocused();
  const [foreground, setForeground] = useState(() => AppState.currentState !== "background");
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      setForeground(state !== "background");
    });
    return () => subscription.remove();
  }, []);
  return focused && foreground;
}

export function useHasBrowser(chatId: string) {
  const { provider, sessionId, activity, demo } = useBrowserSource(chatId);
  return hasLiveBrowser({ liveBrowser: Boolean(provider), sessionId, activity, demo });
}
