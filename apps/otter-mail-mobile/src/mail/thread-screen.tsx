import { getAccountColor, getAccountDisplayName } from "@otter/client/mail/account-style";
import { pickAdvanceTarget } from "@otter/client/mail/advance-direction";
import { mailApi, type ListMessagesResult } from "@otter/client/mail/api";
import { capabilitiesOf } from "@otter/client/mail/capabilities";
import {
  queryKeys,
  useLabels,
  useModifyThread,
  useSyncStatus,
  useThread,
} from "@otter/client/mail/hooks";
import type { MessageSummary } from "@otter/client/mail/types";
import { agentMarkImage } from "@otter/ui-native/components/agent-mark";
import { Button } from "@otter/ui-native/components/button";
import { EmptyState } from "@otter/ui-native/components/empty-state";
import { Spinner } from "@otter/ui-native/components/spinner";
import { Text } from "@otter/ui-native/components/text";
import { alpha, useTheme } from "@otter/ui-native/theme";
import { useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { useImage } from "expo-image";
import { Stack, useLocalSearchParams, useRouter, useSegments } from "expo-router";
import { count, track } from "@otter/client/usage";
import { useEffect, useRef, useState } from "react";
import { LayoutAnimation, ScrollView, StyleSheet, View } from "react-native";

import { CodeCard } from "./code-card.tsx";
import type { NotificationThreadError } from "../notifications/notification-tap.ts";
import { useFullWidthMessages } from "../settings/preferences.ts";
import {
  confirmDelete,
  hasLabels,
  labelChoices,
  LabelSheet,
  useMailActions,
  type LabelPicker,
  type MailAction,
} from "./mail-actions.tsx";
import { useMailboxes } from "./mailboxes.ts";
import { MessageCard, type ReplyMode } from "./message-card.tsx";
import { mailPointer, sendToAgent, useAgentsInstalled } from "./send-to-agent.ts";
import { useVerificationCode } from "./verification-code.ts";

const NOTIFICATION_SYNC_WAIT_MS = 12_000;

export function ThreadScreen() {
  const { account, label, thread, message, source, tap, error, errorMessage } =
    useLocalSearchParams<{
      account?: string;
      label?: string;
      thread?: string;
      message?: string;
      source?: string;
      tap?: string;
      error?: string;
      errorMessage?: string;
    }>();
  // The screen stays as it moves to the next conversation: each one is counted.
  useEffect(() => {
    if (!thread) return;
    track("first_conversation_opened");
    count("conversations_opened");
  }, [thread]);
  return (
    <Conversation
      key={JSON.stringify([
        account ?? "",
        thread ?? "",
        thread ? "" : (message ?? ""),
        error ?? "",
      ])}
      scope={account ?? ""}
      label={label || "INBOX"}
      thread={thread ?? ""}
      message={message}
      fromNotification={source === "notification"}
      tap={tap}
      routeError={error as NotificationThreadError | undefined}
      routeErrorMessage={errorMessage}
    />
  );
}

function Conversation({
  scope,
  label,
  thread,
  message,
  fromNotification,
  tap,
  routeError,
  routeErrorMessage,
}: {
  scope: string;
  label: string;
  thread: string;
  message?: string;
  fromNotification: boolean;
  tap?: string;
  routeError?: NotificationThreadError;
  routeErrorMessage?: string;
}) {
  const router = useRouter();
  const route = useSegments()[0] === "search" ? "/search/thread" : "/thread";
  const queries = useQueryClient();
  const theme = useTheme();
  const agentImage = useImage(agentMarkImage);
  const {
    mailboxes,
    isPending: mailboxesPending,
    isFetching: mailboxesFetching,
    refetch: refetchMailboxes,
  } = useMailboxes();
  const mailbox = mailboxes.find(({ look }) => look.id === scope);
  const account = mailbox?.account;
  const alias = mailbox?.alias;
  const hasThread = thread.length > 0;
  const result = useThread(
    !routeError && account && hasThread ? account.id : null,
    !routeError && hasThread ? thread : null,
    alias,
    { hydrate: true, messageId: message },
  );
  const labels = useLabels(account?.id ?? null, alias);
  const { mutate: modify } = useModifyThread();
  const currentLabels = labels.data ?? [];
  const actions = useMailActions(account, label, currentLabels);
  const agents = useAgentsInstalled();
  const fullWidth = useFullWidthMessages();
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [labelPicker, setLabelPicker] = useState<LabelPicker | null>(null);
  const [retryingTarget, setRetryingTarget] = useState(false);
  const [retryError, setRetryError] = useState<string | undefined>(routeErrorMessage);
  const [syncWaitExpiredFor, setSyncWaitExpiredFor] = useState<string | null>(null);
  const markedRead = useRef(false);
  const lastTap = useRef(tap);
  const { refetch: refetchThread } = result;
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );
  const messages = result.data ?? [];
  const latest = messages.at(-1);
  const replyTo = messages.findLast((entry) => !entry.labelIds.includes("DRAFT"));
  const verification = useVerificationCode(account?.id, replyTo);
  const starred = messages.some((entry) => entry.starred);
  const caps = capabilitiesOf(account);
  const flag = caps.stars ? "star" : "flag";
  const bin = label === "TRASH" || label === "SPAM";
  const removable = label === "TRASH" || label === "SPAM" || label === "DRAFT";
  const summary = latest
    ? {
        ...latest,
        threadLabelIds: [...new Set(messages.flatMap((entry) => entry.labelIds))],
        threadUnread: messages.some((entry) => entry.unread),
        threadStarred: starred,
      }
    : null;
  const waitingForSync = useSyncStatus(
    fromNotification && !routeError && hasThread && result.isSuccess && !latest
      ? (account?.id ?? null)
      : null,
    (status) => status.syncing,
  );
  const syncingEmpty = Boolean(
    fromNotification && !routeError && hasThread && result.isSuccess && !latest && waitingForSync,
  );
  const syncWaitKey = `${thread}:${tap ?? ""}`;
  const syncWaitExpired = syncWaitExpiredFor === syncWaitKey;

  useEffect(() => {
    if (!syncingEmpty) return;
    const timer = setTimeout(() => setSyncWaitExpiredFor(syncWaitKey), NOTIFICATION_SYNC_WAIT_MS);
    return () => clearTimeout(timer);
  }, [syncWaitKey, syncingEmpty]);

  useEffect(() => {
    if (!tap || tap === lastTap.current) return;
    lastTap.current = tap;
    markedRead.current = false;
    if (!routeError && account && hasThread) void refetchThread();
  }, [account, hasThread, refetchThread, routeError, tap]);

  useEffect(() => {
    if (!account || !hasThread || !result.data?.length || markedRead.current) return;
    if (
      fromNotification &&
      message &&
      result.isFetching &&
      !result.data.some((entry) => entry.id === message)
    ) {
      return;
    }
    markedRead.current = true;
    if (result.data.some((entry) => entry.unread)) {
      modify({ accountId: account.id, threadId: thread, removeLabelIds: ["UNREAD"] });
    }
  }, [
    account,
    fromNotification,
    hasThread,
    message,
    modify,
    result.data,
    result.isFetching,
    thread,
  ]);

  async function retryTarget() {
    if (!account || !message) {
      void refetchMailboxes();
      return;
    }
    setRetryingTarget(true);
    setRetryError(undefined);
    try {
      const detail = await mailApi.getMessage(account.id, message);
      if (!mounted.current) return;
      if (detail?.threadId) {
        void queries.invalidateQueries({
          queryKey: ["gmail:thread", account.id, detail.threadId],
          refetchType: "none",
        });
        router.replace({
          pathname: route,
          params: {
            account: scope,
            label,
            thread: detail.threadId,
            message,
            source: "notification",
            tap: `${tap ?? "retry"}:r`,
          },
        });
      } else {
        router.replace({
          pathname: route,
          params: {
            account: scope,
            label,
            message,
            source: "notification",
            tap: tap ?? "retry",
            error: "unavailable",
          },
        });
      }
    } catch (err) {
      if (!mounted.current) return;
      setRetryError(err instanceof Error ? err.message : String(err));
      setRetryingTarget(false);
    }
  }

  function compose(mode: ReplyMode | "draft", message: MessageSummary) {
    router.push({
      pathname: "/compose",
      params:
        mode === "draft"
          ? { account: scope, draft: message.id, thread }
          : { account: scope, replyTo: message.id, mode, thread },
    });
  }

  function goBack() {
    if (router.canGoBack()) router.back();
    else router.replace("/");
  }

  function act(action: MailAction, leaves = false) {
    if (!account || !summary) return;
    const rows =
      queries
        .getQueryData<InfiniteData<ListMessagesResult>>(
          queryKeys.messages(account.id, label, alias),
        )
        ?.pages.flatMap((page) => page.messages) ?? [];
    const index = rows.findIndex(({ threadId }) => threadId === thread);
    const next = leaves && index >= 0 ? pickAdvanceTarget(rows, index) : null;
    const run = () =>
      void actions.run(action, [summary]).then((ok) => {
        if (!ok || !leaves) return;
        if (next)
          router.replace({
            pathname: route,
            params: { account: scope, label, thread: next.threadId },
          });
        else goBack();
      });
    if (action === "delete" || action === "discard") confirmDelete(1, action === "discard", run);
    else run();
  }

  return (
    <View style={styles.fill}>
      <Stack.Screen
        options={{ title: "", headerBackButtonDisplayMode: "minimal", headerShadowVisible: false }}
      />
      {summary && (
        <>
          <Stack.Toolbar placement="right">
            <Stack.Toolbar.Button
              icon={starred ? (caps.stars ? "star.fill" : "flag.fill") : flag}
              tintColor={theme.colors.foreground}
              accessibilityLabel={
                starred ? (caps.stars ? "Unstar" : "Unflag") : caps.stars ? "Star" : "Flag"
              }
              onPress={() => act(starred ? "unstar" : "star")}
            />
            <Stack.Toolbar.Menu
              icon="ellipsis"
              tintColor={theme.colors.foreground}
              accessibilityLabel="More"
            >
              <Stack.Toolbar.Menu inline>
                {replyTo ? (
                  <Stack.Toolbar.MenuAction
                    icon="arrowshape.turn.up.left.2"
                    onPress={() => compose("replyAll", replyTo)}
                  >
                    Reply all
                  </Stack.Toolbar.MenuAction>
                ) : null}
                {replyTo ? (
                  <Stack.Toolbar.MenuAction
                    icon="arrowshape.turn.up.right"
                    onPress={() => compose("forward", replyTo)}
                  >
                    Forward
                  </Stack.Toolbar.MenuAction>
                ) : null}
              </Stack.Toolbar.Menu>
              <Stack.Toolbar.Menu inline>
                <Stack.Toolbar.MenuAction
                  icon={summary.threadUnread ? "envelope.open" : "envelope.badge"}
                  onPress={() => act(summary.threadUnread ? "read" : "unread")}
                >
                  {summary.threadUnread ? "Mark as read" : "Mark as unread"}
                </Stack.Toolbar.MenuAction>
                <Stack.Toolbar.MenuAction
                  icon={starred ? `${flag}.slash` : flag}
                  onPress={() => act(starred ? "unstar" : "star")}
                >
                  {starred ? (caps.stars ? "Unstar" : "Unflag") : caps.stars ? "Star" : "Flag"}
                </Stack.Toolbar.MenuAction>
                {hasLabels(account, currentLabels) ? (
                  <Stack.Toolbar.Menu
                    title={caps.foldersAndCategories ? "Categories" : "Labels"}
                    icon="tag"
                  >
                    {labelChoices("label", account, currentLabels).map(({ id, title }) => (
                      <Stack.Toolbar.MenuAction
                        key={id}
                        isOn={summary.threadLabelIds.includes(id)}
                        onPress={() => void actions.changeLabel("label", id, [summary])}
                      >
                        {title}
                      </Stack.Toolbar.MenuAction>
                    ))}
                  </Stack.Toolbar.Menu>
                ) : null}
                {caps.archiveFolder ? (
                  <Stack.Toolbar.MenuAction icon="folder" onPress={() => setLabelPicker("move")}>
                    Move to
                  </Stack.Toolbar.MenuAction>
                ) : null}
              </Stack.Toolbar.Menu>
              <Stack.Toolbar.Menu inline>
                {actions.canArchive(summary) ? (
                  <Stack.Toolbar.MenuAction icon="archivebox" onPress={() => act("archive", true)}>
                    Archive
                  </Stack.Toolbar.MenuAction>
                ) : null}
                {bin || label === "ARCHIVE" ? (
                  <Stack.Toolbar.MenuAction
                    icon="tray.and.arrow.down"
                    onPress={() => act("restore", true)}
                  >
                    Move to Inbox
                  </Stack.Toolbar.MenuAction>
                ) : null}
                {!bin && label !== "DRAFT" ? (
                  <Stack.Toolbar.MenuAction icon="xmark.bin" onPress={() => act("junk", true)}>
                    Report junk
                  </Stack.Toolbar.MenuAction>
                ) : null}
                <Stack.Toolbar.MenuAction
                  icon="trash"
                  destructive
                  onPress={() =>
                    act(removable ? (label === "DRAFT" ? "discard" : "delete") : "trash", true)
                  }
                >
                  {label === "DRAFT"
                    ? "Discard draft"
                    : label === "TRASH"
                      ? "Delete forever"
                      : "Trash"}
                </Stack.Toolbar.MenuAction>
              </Stack.Toolbar.Menu>
            </Stack.Toolbar.Menu>
          </Stack.Toolbar>
        </>
      )}
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={[styles.content, { paddingHorizontal: 0 }]}
      >
        {routeError === "missing-account" ? (
          <EmptyState
            icon="envelope"
            title="Mailbox unavailable"
            description="This mailbox isn't connected on this iPhone."
            actions={<Button title="Back to Mail" onPress={goBack} />}
          />
        ) : routeError === "signed-out" ? (
          <EmptyState
            icon="envelope"
            title="Sign in required"
            description={
              account
                ? `Sign in to ${account.email} in Settings to read this conversation.`
                : "Sign in to this mailbox in Settings to read this conversation."
            }
            actions={
              account ? (
                <Button
                  title="Mailbox settings"
                  onPress={() =>
                    router.push(
                      { pathname: "/settings/mailbox", params: { account: account.id } },
                      { withAnchor: true },
                    )
                  }
                />
              ) : (
                <Button
                  title="Settings"
                  onPress={() => router.push("/settings", { withAnchor: true })}
                />
              )
            }
          />
        ) : routeError === "unavailable" ? (
          <EmptyState
            icon="envelope"
            title="Conversation unavailable"
            description="This conversation may have been deleted."
            actions={<Button title="Back to Mail" onPress={goBack} />}
          />
        ) : routeError === "failed" ? (
          retryingTarget ? (
            <Spinner />
          ) : (
            <EmptyState
              icon="envelope"
              title="Couldn't load conversation"
              description={retryError}
              actions={<Button title="Try again" onPress={() => void retryTarget()} />}
            />
          )
        ) : !mailbox ? (
          mailboxesPending || mailboxesFetching ? (
            <Spinner />
          ) : (
            <EmptyState
              icon="envelope"
              title="Mailbox unavailable"
              description="This mailbox isn't available right now."
              actions={<Button title="Try again" onPress={() => void refetchMailboxes()} />}
            />
          )
        ) : !hasThread ? (
          message ? (
            <Spinner />
          ) : (
            <EmptyState
              icon="envelope"
              title="Conversation unavailable"
              actions={<Button title="Back to Mail" onPress={goBack} />}
            />
          )
        ) : result.isPending ? (
          <Spinner />
        ) : result.isError ? (
          <EmptyState
            icon="envelope"
            title="Couldn't load conversation"
            description={result.error.message}
            actions={<Button title="Try again" onPress={() => void result.refetch()} />}
          />
        ) : result.isSuccess && !latest ? (
          account?.signedOut ? (
            <EmptyState
              icon="envelope"
              title="Sign in required"
              description={`Sign in to ${account.email} in Settings to read this conversation.`}
              actions={
                <Button
                  title="Mailbox settings"
                  onPress={() =>
                    router.push(
                      { pathname: "/settings/mailbox", params: { account: account.id } },
                      { withAnchor: true },
                    )
                  }
                />
              }
            />
          ) : syncingEmpty && !syncWaitExpired ? (
            <Spinner />
          ) : (
            <EmptyState
              icon="envelope"
              title="Conversation unavailable"
              actions={<Button title="Try again" onPress={() => void result.refetch()} />}
            />
          )
        ) : null}
        {latest && account && (
          <>
            <Text
              accessibilityRole="header"
              size="2xl"
              weight="semibold"
              lineBreakStrategyIOS="push-out"
              selectable
              style={styles.subject}
            >
              {messages[0]?.subject || "(No subject)"}
            </Text>
            {mailbox && summary && (
              <View style={styles.threadLabels}>
                <View
                  style={[styles.mailboxDot, { backgroundColor: getAccountColor(mailbox.look) }]}
                />
                <Text size="body" color="mutedForeground">
                  {getAccountDisplayName(mailbox.look)}
                </Text>
                {currentLabels
                  .filter(
                    (label) => label.type === "user" && summary.threadLabelIds.includes(label.id),
                  )
                  .map(({ id, name, color }) => (
                    <Text
                      key={id}
                      size="xs"
                      weight="medium"
                      style={[
                        styles.label,
                        {
                          backgroundColor: alpha(
                            color?.backgroundColor ?? theme.colors.mutedForeground,
                            0.18,
                          ),
                        },
                      ]}
                    >
                      {name.split("/").at(-1)}
                    </Text>
                  ))}
              </View>
            )}
            {verification && (
              <View style={{ marginHorizontal: 20 }}>
                <CodeCard
                  code={verification}
                  onTrash={bin ? undefined : () => act("trash", true)}
                />
              </View>
            )}
            {messages.map((message) => (
              <MessageCard
                key={message.id}
                message={message}
                account={account.id}
                email={account.email}
                scope={scope}
                agents={agents}
                fullWidth={fullWidth}
                opened={expanded[message.id] ?? message.id === latest.id}
                toggle={() => {
                  LayoutAnimation.configureNext(
                    LayoutAnimation.create(200, "easeInEaseOut", "opacity"),
                  );
                  setExpanded((current) => ({
                    ...current,
                    [message.id]: !(current[message.id] ?? message.id === latest.id),
                  }));
                }}
                onCompose={compose}
              />
            ))}
          </>
        )}
      </ScrollView>
      {latest && summary && (
        <Stack.Toolbar>
          {actions.canArchive(summary) ? (
            <Stack.Toolbar.Button
              icon="archivebox"
              tintColor={theme.colors.foreground}
              onPress={() => act("archive", true)}
            >
              Archive
            </Stack.Toolbar.Button>
          ) : bin || label === "ARCHIVE" ? (
            <Stack.Toolbar.Button
              icon="tray.and.arrow.down"
              tintColor={theme.colors.foreground}
              onPress={() => act("restore", true)}
            >
              Move to Inbox
            </Stack.Toolbar.Button>
          ) : null}
          <Stack.Toolbar.Button
            icon="trash"
            tintColor={theme.colors.foreground}
            onPress={() =>
              act(removable ? (label === "DRAFT" ? "discard" : "delete") : "trash", true)
            }
          >
            {removable ? (label === "DRAFT" ? "Discard draft" : "Delete forever") : "Trash"}
          </Stack.Toolbar.Button>
          <Stack.Toolbar.Spacer />
          {agents && account ? (
            <Stack.Toolbar.Button
              image={agentImage}
              iconRenderingMode="template"
              tintColor={theme.colors.foreground}
              onPress={() => sendToAgent([mailPointer(account.email, summary)])}
            >
              Send to agent
            </Stack.Toolbar.Button>
          ) : null}
          {latest.labelIds.includes("DRAFT") ? (
            <Stack.Toolbar.Button
              icon="square.and.pencil"
              tintColor={theme.colors.foreground}
              onPress={() => compose("draft", latest)}
            >
              Edit draft
            </Stack.Toolbar.Button>
          ) : replyTo ? (
            <Stack.Toolbar.Button
              icon="arrowshape.turn.up.left"
              tintColor={theme.colors.foreground}
              onPress={() => compose("reply", replyTo)}
            >
              Reply
            </Stack.Toolbar.Button>
          ) : null}
        </Stack.Toolbar>
      )}
      <LabelSheet
        kind={labelPicker}
        account={account}
        labels={currentLabels}
        threads={summary ? [summary] : []}
        onClose={() => setLabelPicker(null)}
        onChange={(kind, id) => {
          if (!summary) return;
          void actions.changeLabel(kind, id, [summary]).then((ok) => {
            if (ok && kind === "move" && id !== label) goBack();
          });
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: { paddingTop: 8, gap: 8 },
  subject: { marginHorizontal: 20 },
  threadLabels: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 6,
    marginHorizontal: 20,
    marginBottom: 12,
  },
  mailboxDot: { width: 7, height: 7, borderRadius: 4 },
  label: { paddingHorizontal: 7, paddingVertical: 3, borderRadius: 9, overflow: "hidden" },
});
