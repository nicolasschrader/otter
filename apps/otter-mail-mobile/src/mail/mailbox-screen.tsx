import { getAccountDisplayName } from "@otter/client/mail/account-style";
import { mailApi } from "@otter/client/mail/api";
import { capabilitiesOf } from "@otter/client/mail/capabilities";
import { useLabels, useMarkLabelRead, useMessages, useSyncStatus } from "@otter/client/mail/hooks";
import { folderName } from "@otter/client/mail/label-names";
import { groupMessagesByDay } from "@otter/client/mail/rows";
import type { MessageSummary, SyncStatus } from "@otter/client/mail/types";
import { startup } from "@otter/mobile/start";
import { AgentMark, agentMarkImage } from "@otter/ui-native/components/agent-mark";
import { Button } from "@otter/ui-native/components/button";
import { Chip } from "@otter/ui-native/components/chip";
import { EmptyState } from "@otter/ui-native/components/empty-state";
import { Glass, GlassGroup } from "@otter/ui-native/components/glass";
import { Icon } from "@otter/ui-native/components/icon";
import { Spinner } from "@otter/ui-native/components/spinner";
import { Text } from "@otter/ui-native/components/text";
import { useTheme } from "@otter/ui-native/theme";
import { FlashList, type FlashListRef, type ListRenderItemInfo } from "@shopify/flash-list";
import { useImage } from "expo-image";
import { Link, Stack, useRouter } from "expo-router";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from "react";
import { LayoutAnimation, Pressable, ScrollView, StyleSheet, View } from "react-native";
import Animated, {
  LayoutAnimationConfig,
  SlideInDown,
  SlideOutDown,
  useAnimatedStyle,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { autoBenchmark, benchmarkAccountId } from "../core.ts";
import { MAIL_BAR_HEIGHT, MailButton, useFolderMenuSections } from "../frame/mail-bar.tsx";
import { placeIcon } from "../frame/mail-places.tsx";
import { MenuButton, type MenuAction } from "../frame/menu-button.tsx";
import { setPlace } from "../frame/navigation.ts";
import { UsageCard } from "../frame/usage-card.tsx";
import { usePreference } from "../settings/preferences.ts";
import { BenchmarkStatus } from "./benchmark-status.tsx";
import { dayLabel } from "./format-date.ts";
import {
  confirmDelete,
  hasLabels,
  labelChoices,
  LabelSheet,
  mailFailure,
  useMailActions,
  type LabelPicker,
  type MailAction,
} from "./mail-actions.tsx";
import { MailRow } from "./mail-row.tsx";
import { rowLabels } from "@otter/client/mail/rows";
import { useRecoveries, useRecoveryOwner, type RecoveryDraft } from "./draft-recovery.ts";
import { mayHaveVerificationCode } from "./verification-code.ts";
import type { Mailbox } from "./mailboxes.ts";
import { mailPointer, sendToAgent, useAgentsInstalled } from "./send-to-agent.ts";

const empty: MessageSummary[] = [];
const emptyDrafts: RecoveryDraft[] = [];
const codeLifetime = 30 * 60_000;
type Row = { day: number; count: number; unread: number } | { message: MessageSummary };
/** What takes a conversation out of the list it's in. */
const leavesList = new Set<MailAction>([
  "archive",
  "trash",
  "restore",
  "junk",
  "delete",
  "discard",
]);
/** Selecting swaps the bar for the selection's, as SwiftUI's `.smooth(duration: 0.18)`. */
export const barIn = SlideInDown.duration(200);
export const barOut = SlideOutDown.duration(180);
const unread = (message: MessageSummary) => message.threadUnread ?? message.unread;
const syncFlags = ({ signInNeeded, syncing }: SyncStatus) => ({ signInNeeded, syncing });

// A message keeps its row while the list refetches (React Query keeps unchanged messages as they
// were), so the rows that didn't change aren't drawn again.
const messageRows = new WeakMap<MessageSummary, Row>();
function messageRow(message: MessageSummary): Row {
  let row = messageRows.get(message);
  if (!row) messageRows.set(message, (row = { message }));
  return row;
}

/** What a list shares with the home around it: the multi-select state. */
export type HomeFrame = {
  selected: Set<string> | null;
  setSelected: Dispatch<SetStateAction<Set<string> | null>>;
};

/** A mailbox's folder. The home keys it by place, so another starts over: filters, folds, scroll. */
export function MailboxList({
  mailbox,
  label,
  mailboxes,
  frame,
}: {
  mailbox: Mailbox;
  label: string;
  mailboxes: Mailbox[];
  frame: HomeFrame;
}) {
  const { selected, setSelected } = frame;
  const { account, alias, look } = mailbox;
  const owner = useRecoveryOwner();
  const recoveries = useRecoveries(owner, label === "DRAFT").data;
  const keptDrafts = useMemo(
    () =>
      label === "DRAFT" && recoveries
        ? recoveries.filter(
            (draft) =>
              draft.account === look.id ||
              (!alias &&
                (draft.sender.id === account.id ||
                  draft.sender.id === account.email.toLowerCase()) &&
                !mailboxes.some(({ look }) => look.id === draft.account)),
          )
        : emptyDrafts,
    [label, recoveries, look.id, alias, account.id, account.email, mailboxes],
  );
  const labels = useLabels(account.id, alias);
  const messages = useMessages(account.id, label, alias);
  const sync = useSyncStatus(account.id, syncFlags);
  const markLabelRead = useMarkLabelRead();
  const insets = useSafeAreaInsets();
  const theme = useTheme();
  const agentImage = useImage(agentMarkImage);
  const router = useRouter();
  const groupByDay = usePreference("otter:group-messages-by-day") !== "false";
  const fullWidth = usePreference("otter:full-width-rows") === "true";
  const [clock, setClock] = useState(Date.now);
  const [labelPicker, setLabelPicker] = useState<LabelPicker | null>(null);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<number>>(() => new Set());
  const [refreshing, setRefreshing] = useState(false);
  const list = useRef<FlashListRef<Row>>(null);
  const autoScroll = useCallback(
    (offset: number) => list.current?.scrollToOffset({ offset, animated: true }),
    [],
  );
  const agents = useAgentsInstalled();
  const currentLabels = labels.data ?? [];
  const capabilities = capabilitiesOf(account);
  const actions = useMailActions(account, label, currentLabels);
  const isBenchmark = benchmarkAccountId === account.id;
  const signInNeeded = account.signedOut || sync?.signInNeeded;
  const isBin = label === "TRASH" || label === "SPAM";
  const destructive = label === "DRAFT" ? "discard" : isBin ? "delete" : "trash";
  const destructiveTitle =
    destructive === "discard"
      ? "Discard draft"
      : destructive === "delete"
        ? "Delete forever"
        : "Trash";
  const title =
    folderName(label, capabilities) ??
    currentLabels.find((folder) => folder.id === label)?.name ??
    "Mail";
  const all = useMemo(() => {
    const rows = messages.data?.pages.flatMap((page) => page.messages) ?? empty;
    if (!keptDrafts.length) return rows;
    const known = new Set(keptDrafts.map(({ anchor }) => anchor.messageId));
    return rows.filter(({ id }) => !known.has(id));
  }, [messages.data, keptDrafts]);
  const listed = useMemo(() => (unreadOnly ? all.filter(unread) : all), [all, unreadOnly]);
  const rows = useMemo<Row[]>(() => {
    if (!groupByDay) return listed.map(messageRow);
    return groupMessagesByDay(listed).flatMap(({ day, messages: entries }) => [
      { day, count: entries.length, unread: entries.filter(unread).length },
      ...(collapsed.has(day) ? [] : entries.map(messageRow)),
    ]);
  }, [listed, collapsed, groupByDay]);
  const codes = useMemo(() => {
    const found = new Map<string, number>();
    if (isBenchmark || selected || label === "DRAFT") return found;
    for (const message of listed) {
      const expires = message.date + codeLifetime;
      if (expires <= clock) continue;
      if (mayHaveVerificationCode(message)) found.set(message.threadId, expires);
    }
    return found;
  }, [isBenchmark, selected, label, listed, clock]);
  useEffect(() => {
    if (!codes.size) return;
    const expires = Math.min(...codes.values());
    const timer = setTimeout(() => setClock(Date.now()), Math.max(0, expires - Date.now()) + 10);
    return () => clearTimeout(timer);
  }, [codes]);
  const picked = selected ? listed.filter((message) => selected.has(message.threadId)) : [];

  /** Rows coming and going ease into place, as SwiftUI's `withAnimation` around the change. */
  const animateRows = useCallback((duration: number) => {
    list.current?.prepareForLayoutAnimationRender();
    LayoutAnimation.configureNext(LayoutAnimation.create(duration, "easeInEaseOut", "opacity"));
  }, []);

  function toggleDay(day: number) {
    animateRows(300);
    setCollapsed((current) => {
      const next = new Set(current);
      if (!next.delete(day)) next.add(day);
      return next;
    });
  }

  function toggleSelection(id: string) {
    setSelected((previous) => {
      const next = new Set(previous);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  async function syncNow() {
    if (refreshing) return;
    setRefreshing(true);
    try {
      if (!signInNeeded) await mailApi.syncAccount(account.id);
      await messages.refetch();
      await labels.refetch();
    } catch (error) {
      mailFailure(error);
    } finally {
      setRefreshing(false);
    }
  }

  function act(action: MailAction, entries: MessageSummary[], endSelection = false) {
    const run = () => {
      if (leavesList.has(action)) animateRows(180);
      void actions.run(action, entries).then((ok) => {
        if (ok && endSelection) setSelected(null);
      });
    };
    if (action === "delete" || action === "discard")
      confirmDelete(entries.length, action === "discard", run);
    else run();
  }

  function markAllRead() {
    if (alias || label === "ALL_MAIL") act("read", all.filter(unread));
    else markLabelRead.mutate({ accountId: account.id, labelId: label });
  }

  const labelsTitle = capabilities.foldersAndCategories ? "Categories" : "Labels";
  const selectionActions: MenuAction[] = [
    { title: "Mark as read", icon: "envelope.open", onPress: () => act("read", picked, true) },
    { title: "Mark as unread", icon: "envelope.badge", onPress: () => act("unread", picked, true) },
    ...(hasLabels(account, currentLabels)
      ? [{ title: labelsTitle, icon: "tag" as const, onPress: () => setLabelPicker("label") }]
      : []),
    ...(capabilities.archiveFolder
      ? [{ title: "Move to", icon: "folder" as const, onPress: () => setLabelPicker("move") }]
      : []),
    ...(!isBin && label !== "DRAFT"
      ? [
          {
            title: "Report junk",
            icon: "xmark.bin" as const,
            onPress: () => act("junk", picked, true),
          },
        ]
      : []),
  ];

  const menuChoices = useMemo(
    () => ({
      label: labelChoices("label", account, currentLabels),
      move: labelChoices("move", account, currentLabels),
    }),
    [account, currentLabels],
  );

  function rowMenu(message: MessageSummary) {
    const has = (id: string) => rowLabels(message).includes(id);
    const choices = (kind: "label" | "move") =>
      menuChoices[kind].map(({ id, title }) => (
        <Link.MenuAction
          key={id}
          isOn={has(id)}
          onPress={() => void actions.changeLabel(kind, id, [message])}
        >
          {title}
        </Link.MenuAction>
      ));
    const isUnread = unread(message);
    const starred = message.threadStarred ?? message.starred;
    const mark = capabilities.stars ? "star" : "flag";
    const markTitle = capabilities.stars ? "Star" : "Flag";
    return (
      <Link.Menu>
        <Link.Menu inline>
          {agents ? (
            <Link.MenuAction
              image={agentImage}
              imageRenderingMode="template"
              onPress={() => sendToAgent([mailPointer(account.email, message)])}
            >
              Send to agent
            </Link.MenuAction>
          ) : null}
          <Link.MenuAction
            icon={isUnread ? "envelope.open" : "envelope.badge"}
            onPress={() => act(isUnread ? "read" : "unread", [message])}
          >
            {isUnread ? "Mark as read" : "Mark as unread"}
          </Link.MenuAction>
          <Link.MenuAction
            icon={starred ? `${mark}.slash` : mark}
            onPress={() => act(starred ? "unstar" : "star", [message])}
          >
            {starred ? `Un${markTitle.toLowerCase()}` : markTitle}
          </Link.MenuAction>
          {hasLabels(account, currentLabels) ? (
            <Link.Menu title={labelsTitle} icon="tag">
              {choices("label")}
            </Link.Menu>
          ) : null}
          {capabilities.archiveFolder ? (
            <Link.Menu title="Move to" icon="folder">
              {choices("move")}
            </Link.Menu>
          ) : null}
        </Link.Menu>
        <Link.Menu inline>
          {actions.canArchive(message) ? (
            <Link.MenuAction icon="archivebox" onPress={() => act("archive", [message])}>
              Archive
            </Link.MenuAction>
          ) : null}
          {isBin || label === "ARCHIVE" ? (
            <Link.MenuAction icon="tray.and.arrow.down" onPress={() => act("restore", [message])}>
              Move to Inbox
            </Link.MenuAction>
          ) : null}
          {!isBin && label !== "DRAFT" ? (
            <Link.MenuAction icon="xmark.bin" onPress={() => act("junk", [message])}>
              Report junk
            </Link.MenuAction>
          ) : null}
          <Link.MenuAction icon="trash" destructive onPress={() => act(destructive, [message])}>
            {destructiveTitle}
          </Link.MenuAction>
        </Link.Menu>
      </Link.Menu>
    );
  }

  const own = useMemo(
    () => [account.email, ...(account.sendAs ?? [])],
    [account.email, account.sendAs],
  );
  const codeKey = [...codes.keys()].join("\n");
  const labelsKey = currentLabels.map(({ id, name }) => `${id}:${name}`).join("\n");
  const latest = useRef<RowHandlers>(null!);
  // oxlint-disable-next-line react/refs -- Rows call the latest handlers; `rowContext` says when they draw again.
  latest.current = {
    act,
    toggleSelection,
    toggleDay,
    rowMenu,
    canArchive: actions.canArchive,
    hasCode: (threadId) => codes.has(threadId),
  };
  // Rows draw again when what they show changes, not each time the list does (as sync's status
  // moves): `codeKey`, `labelsKey`, `agents` and the Pilot's image (loaded after the first draw)
  // change what `latest` gives them.
  const rowContext = useMemo<RowContext>(
    () => ({
      look: look.id,
      accountId: account.id,
      label,
      own,
      flagged: !capabilities.stars,
      fullWidth,
      selected,
      collapsed,
      canvas: theme.colors.canvas,
      error: theme.colors.error,
      archive: theme.scheme === "dark" ? "#5e5ce6" : "#5856d6",
      restore: theme.colors.primary,
      destructive,
      destructiveTitle,
      latest,
      keys: [codeKey, labelsKey, agents, agentImage],
    }),
    [
      look.id,
      account.id,
      label,
      own,
      capabilities.stars,
      fullWidth,
      selected,
      collapsed,
      theme.colors.canvas,
      theme.colors.error,
      theme.colors.primary,
      theme.scheme,
      destructive,
      destructiveTitle,
      codeKey,
      labelsKey,
      agents,
      agentImage,
    ],
  );

  const folderSections = useFolderMenuSections({
    mailbox,
    labels: currentLabels,
    selected: label,
    onPick: (id) => setPlace(look.id, id),
    onSync: () => void syncNow(),
  });
  const folderIcon = placeIcon(label, Boolean(capabilities.stars));

  return (
    <>
      <Stack.Screen
        options={{
          title: selected
            ? selected.size === 0
              ? "Select messages"
              : `${selected.size} selected`
            : "",
        }}
      />
      {selected ? (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Button icon="checkmark" onPress={() => setSelected(null)}>
            Done
          </Stack.Toolbar.Button>
        </Stack.Toolbar>
      ) : (
        <>
          <Stack.Toolbar placement="left">
            <Stack.Toolbar.View hidesSharedBackground>
              <View
                style={{ flexDirection: "row", gap: 5 }}
                accessible
                accessibilityRole="header"
                accessibilityLabel={`${title}, ${getAccountDisplayName(look)}`}
              >
                <Text size="xl" weight="semibold" style={{ letterSpacing: -0.4 }}>
                  {title}
                </Text>
                <Text
                  size="xl"
                  weight="medium"
                  color="mutedForeground"
                  style={{ letterSpacing: -0.4 }}
                >
                  {getAccountDisplayName(look)}
                </Text>
              </View>
            </Stack.Toolbar.View>
          </Stack.Toolbar>
          <Stack.Toolbar placement="right">
            <Stack.Toolbar.Menu icon="ellipsis" accessibilityLabel="More">
              <Stack.Toolbar.MenuAction
                icon="checkmark.circle"
                disabled={listed.length === 0}
                onPress={() => setSelected(new Set())}
              >
                Select messages
              </Stack.Toolbar.MenuAction>
              <Stack.Toolbar.MenuAction
                icon="envelope.open"
                disabled={!all.some(unread)}
                onPress={markAllRead}
              >
                Mark all as read
              </Stack.Toolbar.MenuAction>
            </Stack.Toolbar.Menu>
            <Stack.Toolbar.Button
              icon="gearshape"
              accessibilityLabel="Settings"
              onPress={() => router.push("/settings")}
            />
          </Stack.Toolbar>
        </>
      )}
      <View style={{ flex: 1 }}>
        <FlashList
          ref={list}
          data={rows}
          extraData={rowContext}
          getItemType={(item) => ("day" in item ? "day" : "thread")}
          keyExtractor={(item) => ("day" in item ? `day:${item.day}` : item.message.threadId)}
          renderItem={renderRow}
          onViewableItemsChanged={({ viewableItems }) => {
            if (!startup.listShownAt && viewableItems.some(({ item }) => "message" in item))
              startup.listShownAt = Date.now();
          }}
          contentInsetAdjustmentBehavior="automatic"
          contentInset={{ bottom: MAIL_BAR_HEIGHT }}
          scrollIndicatorInsets={{ bottom: MAIL_BAR_HEIGHT }}
          contentContainerStyle={{ paddingBottom: 24 }}
          onEndReached={() => {
            if (messages.hasNextPage && !messages.isFetchingNextPage) void messages.fetchNextPage();
          }}
          onRefresh={() => void syncNow()}
          refreshing={refreshing}
          ListHeaderComponent={
            isBenchmark ? (
              <BenchmarkStatus
                accountId={account.id}
                scrollTo={autoBenchmark ? autoScroll : undefined}
              />
            ) : (
              <View style={styles.listTop}>
                <UsageCard />
                {keptDrafts.map((draft) => (
                  <Pressable
                    key={draft.id}
                    accessibilityRole="button"
                    onPress={() =>
                      router.push({
                        pathname: "/compose",
                        params: { account: look.id, recovery: draft.id },
                      })
                    }
                    style={[styles.banner, { backgroundColor: theme.colors.card }]}
                  >
                    <Icon name="square.and.pencil" color="mutedForeground" />
                    <View style={{ flex: 1 }}>
                      <Text size="md" weight="medium" numberOfLines={1}>
                        {draft.fields.subject || "(No subject)"}
                      </Text>
                      <Text size="body" color="mutedForeground">
                        Saved on this iPhone
                      </Text>
                    </View>
                    <Icon name="chevron.right" size={12} color="mutedForeground" />
                  </Pressable>
                ))}
                {signInNeeded && (
                  <Pressable
                    onPress={() =>
                      router.push(
                        { pathname: "/settings/mailbox", params: { account: look.id } },
                        { withAnchor: true },
                      )
                    }
                    style={[styles.banner, { backgroundColor: theme.colors.card }]}
                    accessibilityRole="button"
                  >
                    <Icon name="exclamationmark.triangle" color="warning" />
                    <Text size="body" style={{ flex: 1 }}>
                      Sign in again to sync this mailbox
                    </Text>
                    <Icon name="chevron.right" size={12} color="mutedForeground" />
                  </Pressable>
                )}
                {
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    style={{ marginHorizontal: -16 }}
                    contentContainerStyle={styles.filters}
                  >
                    <GlassGroup spacing={8} style={styles.filterGroup}>
                      <MenuButton accessibilityLabel={`Folder, ${title}`} sections={folderSections}>
                        <Chip
                          variant="glass"
                          selected
                          text={title}
                          leading={<Icon name={folderIcon} size={13} color="foreground" />}
                        />
                      </MenuButton>
                      <Chip
                        text="All"
                        selected={!unreadOnly}
                        onPress={() => {
                          if (!unreadOnly) return;
                          animateRows(180);
                          setUnreadOnly(false);
                        }}
                      />
                      <Chip
                        text="Unread"
                        selected={unreadOnly}
                        onPress={() => {
                          if (unreadOnly) return;
                          animateRows(180);
                          setUnreadOnly(true);
                        }}
                      />
                    </GlassGroup>
                  </ScrollView>
                }
              </View>
            )
          }
          ListEmptyComponent={
            messages.isPending || (!signInNeeded && sync?.syncing) ? (
              <View style={{ paddingTop: 70 }}>
                <Spinner />
              </View>
            ) : (
              <EmptyState
                icon="tray"
                title={
                  messages.isError
                    ? "Couldn't load messages"
                    : unreadOnly
                      ? "No unread messages"
                      : `Nothing in ${title}`
                }
                description={messages.isError ? messages.error.message : undefined}
                actions={
                  messages.isError ? (
                    <Button title="Try again" onPress={() => void syncNow()} />
                  ) : undefined
                }
              />
            )
          }
          ListFooterComponent={messages.isFetchingNextPage ? <Spinner /> : null}
        />
        <LayoutAnimationConfig skipEntering>
          {selected ? (
            <Animated.View
              entering={barIn}
              exiting={barOut}
              pointerEvents="box-none"
              style={[styles.selectionBar, { bottom: insets.bottom + 6 }]}
            >
              <GlassGroup spacing={12} style={styles.selectionGroup}>
                <MenuButton
                  accessibilityLabel={`${picked.length} selected`}
                  sections={[
                    [
                      {
                        title: picked.length === listed.length ? "Deselect all" : "Select all",
                        onPress: () =>
                          setSelected(
                            picked.length === listed.length
                              ? new Set()
                              : new Set(listed.map((message) => message.threadId)),
                          ),
                      },
                    ],
                  ]}
                >
                  <Glass interactive style={styles.selectionCount}>
                    <Text size="lg">{picked.length} selected</Text>
                  </Glass>
                </MenuButton>
                <View style={{ flex: 1 }} />
                <Glass interactive style={styles.selectionPill}>
                  {agents ? (
                    <MailButton
                      title="Send to agent"
                      disabled={!picked.length}
                      onPress={() => {
                        sendToAgent(picked.map((message) => mailPointer(account.email, message)));
                        setSelected(null);
                      }}
                    >
                      <AgentMark size={23} color={theme.colors.foreground} />
                    </MailButton>
                  ) : null}
                  {isBin || label === "ARCHIVE" ? (
                    <MailButton
                      title="Move to Inbox"
                      disabled={!picked.length}
                      onPress={() => act("restore", picked, true)}
                    >
                      <Icon name="tray.and.arrow.down" size={21} />
                    </MailButton>
                  ) : (
                    <MailButton
                      title="Archive"
                      disabled={!picked.some(actions.canArchive)}
                      onPress={() => act("archive", picked, true)}
                    >
                      <Icon name="archivebox" size={21} />
                    </MailButton>
                  )}
                  <MenuButton
                    accessibilityLabel="Message actions"
                    sections={[
                      // oxlint-disable-next-line react/refs -- The actions read the list's ref when pressed.
                      selectionActions.map((action) => ({ ...action, disabled: !picked.length })),
                    ]}
                  >
                    <View style={[styles.selectionIcon, { opacity: picked.length ? 1 : 0.35 }]}>
                      <Icon name="tag" size={21} />
                    </View>
                  </MenuButton>
                  <MailButton
                    title={destructive === "discard" ? "Discard drafts" : destructiveTitle}
                    disabled={!picked.length}
                    onPress={() => act(destructive, picked, true)}
                  >
                    <Icon name="trash" size={21} />
                  </MailButton>
                </Glass>
              </GlassGroup>
            </Animated.View>
          ) : null}
        </LayoutAnimationConfig>
        <LabelSheet
          kind={labelPicker}
          account={account}
          labels={currentLabels}
          threads={picked}
          onClose={() => setLabelPicker(null)}
          onChange={(kind, id) => {
            void actions.changeLabel(kind, id, picked).then((ok) => {
              if (ok) setSelected(null);
            });
          }}
        />
      </View>
    </>
  );
}

type RowHandlers = {
  act: (action: MailAction, entries: MessageSummary[]) => void;
  toggleSelection: (threadId: string) => void;
  toggleDay: (day: number) => void;
  rowMenu: (message: MessageSummary) => ReactNode;
  canArchive: (message: MessageSummary) => boolean;
  hasCode: (threadId: string) => boolean;
};

type RowContext = {
  look: string;
  accountId: string;
  label: string;
  own: string[];
  flagged: boolean;
  fullWidth: boolean;
  selected: Set<string> | null;
  collapsed: Set<number>;
  canvas: string;
  error: string;
  archive: string;
  restore: string;
  destructive: MailAction;
  destructiveTitle: string;
  latest: RefObject<RowHandlers>;
  keys: unknown[];
};

function renderRow({ item, extraData }: ListRenderItemInfo<Row>) {
  const context = extraData as RowContext;
  if ("day" in item)
    return (
      <DayHeader
        key={item.day}
        day={item.day}
        count={item.count}
        unread={item.unread}
        collapsed={context.collapsed.has(item.day)}
        onToggle={() => context.latest.current.toggleDay(item.day)}
      />
    );
  const message = item.message;
  const { label, selected } = context;
  const handlers = context.latest.current;
  const isBin = label === "TRASH" || label === "SPAM";
  const canRestore = isBin || label === "ARCHIVE";
  return (
    <MailRow
      message={message}
      account={context.look}
      label={label}
      own={context.own}
      codeAccount={handlers.hasCode(message.threadId) ? context.accountId : undefined}
      trashCode={isBin ? undefined : () => handlers.act("trash", [message])}
      flagged={context.flagged}
      fullWidth={context.fullWidth}
      selected={selected?.has(message.threadId)}
      onSelect={selected ? () => handlers.toggleSelection(message.threadId) : undefined}
      leading={
        canRestore
          ? {
              title: "Move to Inbox",
              icon: "tray.and.arrow.down",
              tint: context.restore,
              onPerform: () => handlers.act("restore", [message]),
            }
          : handlers.canArchive(message)
            ? {
                title: "Archive",
                icon: "archivebox",
                tint: context.archive,
                onPerform: () => handlers.act("archive", [message]),
              }
            : undefined
      }
      trailing={{
        title: context.destructiveTitle,
        icon: "trash",
        tint: context.error,
        onPerform: () => handlers.act(context.destructive, [message]),
      }}
      menu={selected ? undefined : handlers.rowMenu(message)}
    />
  );
}

/** A day's header: tap to fold its rows away, the chevron turning with them. */
export function DayHeader({
  day,
  count,
  unread,
  collapsed,
  onToggle,
}: {
  day: number;
  count: number;
  unread: number;
  collapsed: boolean;
  onToggle: () => void;
}) {
  const chevron = useAnimatedStyle(() => ({
    transform: [{ rotate: withTiming(collapsed ? "-90deg" : "0deg", { duration: 300 }) }],
  }));
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: !collapsed }}
      onPress={onToggle}
      style={[styles.day, styles.dayGap]}
    >
      <Animated.View style={chevron}>
        <Icon name="chevron.down" size={9} color="mutedForeground" />
      </Animated.View>
      <Text size="body" weight="medium" style={{ flex: 1 }}>
        {dayLabel(day)}
      </Text>
      <Text size="body" color="mutedForeground" tabular>
        {count}
        {unread > 0 ? ` · ${unread} unread` : ""}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  listTop: { gap: 7, paddingHorizontal: 16 },
  filters: { paddingHorizontal: 16 },
  filterGroup: { flexDirection: "row", alignItems: "center", gap: 6 },
  banner: { flexDirection: "row", alignItems: "center", gap: 10, borderRadius: 16, padding: 12 },
  day: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 20,
    minHeight: 44,
  },
  dayGap: { marginTop: 22 },
  selectionBar: {
    position: "absolute",
    left: 16,
    right: 16,
  },
  selectionGroup: {
    flexDirection: "row",
    alignItems: "center",
  },
  selectionPill: { flexDirection: "row", alignItems: "center", padding: 2 },
  selectionCount: { justifyContent: "center", height: 48, paddingHorizontal: 18 },
  selectionIcon: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
});
