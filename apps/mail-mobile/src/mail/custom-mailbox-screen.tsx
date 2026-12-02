import { getAccountColor, getAccountDisplayName } from "@otter/client/mail/account-style";
import { mailApi } from "@otter/client/mail/api";
import { capabilitiesOf } from "@otter/client/mail/capabilities";
import {
  CUSTOM_MAILBOX_FOLDERS,
  customFolderRules,
  memberName,
  type CustomMember,
} from "@otter/client/mail/custom-mailboxes";
import {
  useCombinedCounts,
  useCombinedMessages,
  useLabels,
  useSyncAccountLabels,
} from "@otter/client/mail/hooks";
import { ALL_MAIL_LABEL_ID, ARCHIVE_LABEL_ID } from "@otter/client/mail/label-names";
import { groupMessagesByDay } from "@otter/client/mail/rows";
import type { MessageSummary } from "@otter/client/mail/types";
import { EmptyState } from "@otter/ui-native/components/empty-state";
import { Spinner } from "@otter/ui-native/components/spinner";
import { Text } from "@otter/ui-native/components/text";
import { alpha, useTheme } from "@otter/ui-native/theme";
import { FlashList } from "@shopify/flash-list";
import { useRouter } from "expo-router";
import { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import {
  CustomPlacesCard,
  customFolderName,
  customStars,
  MailBar,
  MailboxesCard,
  MailPopover,
  RecentsCard,
} from "../frame/mail-bar.tsx";
import { UsageCard } from "../frame/usage-card.tsx";
import { usePreference } from "../settings/preferences.ts";
import { confirmDelete, useMailActions, type MailAction } from "./mail-actions.tsx";
import { MailRow } from "./mail-row.tsx";
import { DayHeader } from "./mailbox-screen.tsx";
import type { CustomBox, Mailbox } from "./mailboxes.ts";

type Row = { day: number; count: number; unread: number } | { message: MessageSummary };
const unread = (message: MessageSummary) => message.threadUnread ?? message.unread;
const lookId = ({ account, alias }: CustomMember) => alias?.id ?? account.id;

/** Its own folder in the mailbox a member is: Gmail keeps what left the Inbox in All Mail. */
const ownFolder = ({ account }: CustomMember, folder: string) =>
  folder === ARCHIVE_LABEL_ID && !capabilitiesOf(account).archiveFolder
    ? ALL_MAIL_LABEL_ID
    : folder;

/**
 * A conversation's mailbox: its account's own, as on the Mac and the web, even when it came
 * through an alias mailbox (two of one account's can both have it); replies then go from the
 * address it was sent to.
 */
const memberOf = (members: CustomMember[], message: MessageSummary): CustomMember | undefined => {
  const member = members.find(({ account }) => account.id === message.accountId);
  return member && { account: member.account };
};

/**
 * A custom mailbox, made on the Mac or the web: one of its folders from every mailbox that feeds
 * it. Each conversation opens, and acts, in the mailbox it's in.
 */
export function CustomMailboxScreen({
  box,
  label,
  switcher,
}: {
  box: CustomBox;
  label: string;
  switcher: (Mailbox | CustomBox)[];
}) {
  const folder = (CUSTOM_MAILBOX_FOLDERS as readonly string[]).includes(label) ? label : "INBOX";
  const { members, look } = box;
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const theme = useTheme();
  const groupByDay = usePreference("otter:group-messages-by-day") !== "false";
  const fullWidth = usePreference("otter:full-width-rows") === "true";
  const stars = customStars(box);
  const messages = useCombinedMessages(customFolderRules(members, folder));
  const [inbox] = useCombinedCounts([customFolderRules(members, "INBOX")]);
  const [sheet, setSheet] = useState<"mailboxes" | "folders" | null>(null);
  const [recent, setRecent] = useState<string | null>(null);
  const recentMessages = useCombinedMessages(
    customFolderRules(members, recent ?? "INBOX"),
    recent !== null,
  );
  const [collapsed, setCollapsed] = useState<Set<number>>(() => new Set());
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const title = customFolderName(folder, stars);
  const first = members[0];
  useSyncAccountLabels([...new Set(members.map(({ account }) => account.id))], true);

  const loaded = messages.data?.pages.flatMap((page) => page.messages) ?? [];
  const all = unreadOnly ? loaded.filter(unread) : loaded;
  const rows: Row[] = groupByDay
    ? groupMessagesByDay(all).flatMap(({ day, messages: entries }) => [
        { day, count: entries.length, unread: entries.filter(unread).length },
        ...(collapsed.has(day) ? [] : entries.map((message) => ({ message }))),
      ])
    : all.map((message) => ({ message }));
  const stickyDays = rows.flatMap((row, index) => ("day" in row ? [index] : []));

  function open(next: string, place: string) {
    setSheet(null);
    router.setParams({ account: next, label: place });
  }

  async function syncNow() {
    setRefreshing(true);
    try {
      const accounts = new Set(members.map(({ account }) => account.id));
      await Promise.allSettled([...accounts].map((id) => mailApi.syncAccount(id)));
      await messages.refetch();
    } finally {
      setRefreshing(false);
    }
  }

  function compose() {
    if (first) router.push({ pathname: "/compose", params: { account: lookId(first) } });
  }

  return (
    <View style={{ flex: 1, paddingTop: insets.top }}>
      <View style={styles.header}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${title}, ${getAccountDisplayName(look)}, show folders`}
          onPress={() => setSheet(sheet === "folders" ? null : "folders")}
          style={styles.heading}
        >
          <Text size="xl" numberOfLines={1}>
            <Text size="xl" weight="semibold">
              {title}
            </Text>{" "}
            <Text size="xl" color="mutedForeground">
              {getAccountDisplayName(look)}
            </Text>
          </Text>
        </Pressable>
      </View>
      <FlashList
        key={`${look.id}\n${folder}`}
        data={rows}
        extraData={{ collapsed, fullWidth, folder }}
        getItemType={(item) => ("day" in item ? "day" : "thread")}
        keyExtractor={(item) =>
          "day" in item ? `day:${item.day}` : `${item.message.accountId}:${item.message.threadId}`
        }
        stickyHeaderIndices={stickyDays}
        renderItem={({ item, target }) => {
          if ("day" in item)
            return (
              <DayHeader
                day={item.day}
                count={item.count}
                unread={item.unread}
                collapsed={collapsed.has(item.day)}
                sticky={target === "StickyHeader"}
                canvas={theme.colors.canvas}
                onToggle={() =>
                  setCollapsed((current) => {
                    const next = new Set(current);
                    if (!next.delete(item.day)) next.add(item.day);
                    return next;
                  })
                }
              />
            );
          const member = memberOf(members, item.message);
          return member ? (
            <MemberRow
              message={item.message}
              member={member}
              folder={folder}
              fullWidth={fullWidth}
              many={members.length > 1}
            />
          ) : null;
        }}
        contentContainerStyle={{ paddingBottom: insets.bottom + 125 }}
        onEndReached={() => {
          if (messages.hasNextPage && !messages.isFetchingNextPage) void messages.fetchNextPage();
        }}
        onRefresh={() => void syncNow()}
        refreshing={refreshing}
        ListHeaderComponent={
          <View style={styles.listTop}>
            <UsageCard />
            <View style={styles.filters}>
              {["All", "Unread"].map((filter, index) => {
                const active = unreadOnly === Boolean(index);
                return (
                  <Pressable
                    key={filter}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    onPress={() => setUnreadOnly(Boolean(index))}
                    style={[
                      styles.filter,
                      active && { backgroundColor: alpha(theme.colors.foreground, 0.08) },
                    ]}
                  >
                    <Text
                      size="md"
                      weight="medium"
                      color={active ? "foreground" : "mutedForeground"}
                    >
                      {filter}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>
        }
        ListEmptyComponent={
          messages.isLoading ? (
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
              description={
                members.length === 0 ? "None of its mailboxes is on this iPhone." : undefined
              }
            />
          )
        }
        ListFooterComponent={messages.isFetchingNextPage ? <Spinner /> : null}
      />
      <MailPopover
        visible={recent !== null}
        reading={false}
        align={recent === "DRAFT" ? "right" : "left"}
        onClose={() => setRecent(null)}
      >
        <RecentsCard
          folder={recent ?? "INBOX"}
          messages={recentMessages.data?.pages[0]?.messages ?? []}
          onOpen={(message) => {
            const member = memberOf(members, message);
            const place = recent ?? "INBOX";
            setRecent(null);
            if (!member) return;
            router.push({
              pathname: "/mail/[account]/[label]/[thread]",
              params: {
                account: lookId(member),
                label: ownFolder(member, place),
                thread: message.threadId,
              },
            });
          }}
          onCompose={() => {
            setRecent(null);
            compose();
          }}
        />
      </MailPopover>
      <MailPopover
        visible={sheet === "mailboxes"}
        reading={false}
        align="left"
        onClose={() => setSheet(null)}
      >
        <MailboxesCard
          mailboxes={switcher}
          current={look.id}
          onPick={(id) => open(id, "INBOX")}
          onManage={() => {
            setSheet(null);
            router.push("/settings/mailboxes", { withAnchor: true });
          }}
        />
      </MailPopover>
      <MailPopover
        visible={sheet === "folders"}
        reading={false}
        align="right"
        onClose={() => setSheet(null)}
      >
        <CustomPlacesCard box={box} selected={folder} onPick={(id) => open(look.id, id)} />
      </MailPopover>
      <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
        <MailBar
          look={look}
          stars={stars}
          label={folder}
          reading={false}
          unread={Boolean(inbox?.unread)}
          onMailbox={() => {
            setRecent(null);
            setSheet(sheet === "mailboxes" ? null : "mailboxes");
          }}
          onLabel={(id) => open(look.id, id)}
          onFolders={() => {
            setRecent(null);
            setSheet(sheet === "folders" ? null : "folders");
          }}
          onSearch={() => {
            if (first) router.push({ pathname: "/search", params: { account: lookId(first) } });
          }}
          onCompose={compose}
          onSettings={() => router.push("/settings")}
          onRecents={(place) => {
            setSheet(null);
            setRecent(place);
          }}
        />
      </View>
    </View>
  );
}

/** A conversation, opened and acted on in the mailbox it's in. */
function MemberRow({
  message,
  member,
  folder,
  fullWidth,
  many,
}: {
  message: MessageSummary;
  member: CustomMember;
  folder: string;
  fullWidth: boolean;
  many: boolean;
}) {
  const theme = useTheme();
  const { account } = member;
  const label = ownFolder(member, folder);
  const labels = useLabels(account.id).data ?? [];
  const actions = useMailActions(account, label, labels);
  const isBin = label === "TRASH" || label === "SPAM";
  const act = (action: MailAction) => {
    const run = () => void actions.run(action, [message]);
    if (action === "delete" || action === "discard") confirmDelete(1, action === "discard", run);
    else run();
  };
  const destructive: MailAction = label === "DRAFT" ? "discard" : isBin ? "delete" : "trash";
  return (
    <MailRow
      message={message}
      account={lookId(member)}
      label={label}
      own={[account.email, ...(account.sendAs ?? [])]}
      flagged={!capabilitiesOf(account).stars}
      fullWidth={fullWidth}
      mailbox={
        many
          ? {
              name: memberName(member),
              color: member.alias ? member.alias.color : getAccountColor(account),
            }
          : undefined
      }
      leading={
        isBin || label === ARCHIVE_LABEL_ID
          ? {
              title: "Move to Inbox",
              icon: "tray.and.arrow.down",
              tint: theme.colors.primary,
              onPerform: () => act("restore"),
            }
          : actions.canArchive(message)
            ? {
                title: "Archive",
                icon: "archivebox",
                tint: theme.scheme === "dark" ? "#5e5ce6" : "#5856d6",
                onPerform: () => act("archive"),
              }
            : undefined
      }
      trailing={{
        title:
          destructive === "discard"
            ? "Discard draft"
            : destructive === "delete"
              ? "Delete forever"
              : "Trash",
        icon: "trash",
        tint: theme.colors.error,
        onPerform: () => act(destructive),
      }}
    />
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 50,
    paddingHorizontal: 16,
  },
  heading: { flex: 1, paddingVertical: 3, alignItems: "flex-start" },
  listTop: { gap: 7, paddingHorizontal: 16 },
  filters: { flexDirection: "row", gap: 3, paddingTop: 10, paddingBottom: 8 },
  filter: {
    minHeight: 36,
    paddingHorizontal: 16,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 18,
  },
});
