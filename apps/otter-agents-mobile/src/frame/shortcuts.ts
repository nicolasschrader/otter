import { PROVIDERS_KEY } from "@otter/client/agents/agent-providers";
import { agentApi } from "@otter/client/agents/api";
import { newChat } from "@otter/client/agents/chat-store";
import { useQueryClient } from "@tanstack/react-query";
import { requireNativeModule, type EventSubscription } from "expo";
import { router, useRootNavigationState } from "expo-router";
import { useEffect } from "react";

import { closeSheets, openChat } from "./navigation.ts";

const shortcuts = requireNativeModule<{
  take(): Promise<string | null>;
  addListener(event: "request", listener: () => void): EventSubscription;
}>("OtterAgentShortcuts");

/**
 * What the app's App Intents ask (New Chat, from Shortcuts or the Action Button), once the
 * router is ready and you're signed in: the one waiting since launch, then each as it comes.
 * New Chat is the ask bar's: the selected agent's new chat, or agent setup when there's none.
 */
export function useFollowShortcuts(signedIn: boolean) {
  const navigationKey = useRootNavigationState()?.key;
  const qc = useQueryClient();

  useEffect(() => {
    if (!signedIn || !navigationKey) return;
    async function take() {
      if ((await shortcuts.take()) !== "new-chat") return;
      const { selected } = await qc.ensureQueryData({
        queryKey: PROVIDERS_KEY,
        queryFn: () => agentApi.providers(),
      });
      if (selected) return void openChat(newChat(selected));
      closeSheets();
      router.navigate("/settings/agents/new");
    }
    void take();
    const subscription = shortcuts.addListener("request", () => void take());
    return () => subscription.remove();
  }, [signedIn, navigationKey, qc]);
}
