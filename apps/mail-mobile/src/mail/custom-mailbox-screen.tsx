import { getAccountColor, getAccountDisplayName } from "@otter/client/mail/account-style";
import { mailApi } from "@otter/client/mail/api";
import { capabilitiesOf } from "@otter/client/mail/capabilities";
import {
  CUSTOM_MAILBOX_FOLDERS,
  customFolderRules,
  memberName,
  type CustomMember,
} from "@otter/client/mail/custom-mailboxes";
import { useCombinedMessages, useLabels } from "@otter/client/mail/hooks";
import { ALL_MAIL_LABEL_ID, ARCHIVE_LABEL_ID } from "@otter/client/mail/label-names";
import { groupMessagesByDay } from "@otter/client/mail/rows";
import type { MessageSummary } from "@otter/client/mail/types";
import { Chip } from "@otter/ui-native/components/chip";
import { EmptyState } from "@otter/ui-native/components/empty-state";
import { GlassGroup } from "@otter/ui-native/components/glass";
import { Icon } from "@otter/ui-native/components/icon";
import { Spinner } from "@otter/ui-native/components/spinner";
import { Text } from "@otter/ui-native/components/text";
import { useTheme } from "@otter/ui-native/theme";
import { FlashList } from "@shopify/flash-list";
import { Stack, useRouter } from "expo-router";
import { useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";

import {
  MAIL_BAR_HEIGHT,
  customFolderName,
  customStars,
  useCustomFolderMenuSections,
} from "../frame/mail-bar.tsx";
import { placeIcon } from "../frame/mail-places.tsx";
import { MenuButton } from "../frame/menu-button.tsx";
import { setPlace } from "../frame/navigation.ts";
import { UsageCard } from "../frame/usage-card.tsx";
import { usePreference } from "../settings/preferences.ts";
import { confirmDelete, useMailActions, type MailAction } from "./mail-actions.tsx";
import { MailRow } from "./mail-row.tsx";
import { DayHeader } from "./mailbox-screen.tsx";
import type { CustomBox } from "./mailboxes.ts";

type Row = { day: number; count: number; unread: number } | { message: MessageSummary };
const unread = (message: MessageSummary) => message.threadUnread ?? message.unread;
export const lookId = ({ account, alias }: CustomMember) => alias?.id ?? account.id;

/** Its own folder in the mailbox a member is: Gmail keeps what left the Inbox in All Mail. */
export const ownFolder = ({ account }: CustomMember, folder: string) =>
  folder === ARCHIVE_LABEL_ID && !capabilitiesOf(account).archiveFolder
    ? ALL_MAIL_LABEL_ID
    : folder;

/**
 * A conversation's mailbox: its account's own, as on the Mac and the web, even when it came
 * through an alias mailbox (two of one account's can both have it); replies then go from the
 * address it was sent to.
 */
export const memberOf = (
  members: CustomMember[],
  message: MessageSummary,
): CustomMember | undefined => {
  const member = members.find(({ account }) => account.id === message.accountId);
  return member && { account: member.account };
};

/** The folder a custom mailbox shows: one it has, else its Inbox. */
export const customFolder = (label: string) =>
  (CUSTOM_MAILBOX_FOLDERS as readonly string[]).includes(label) ? label : "INBOX";

/**
 * A custom mailbox, made on the Mac or the web: one of its folders from every mailbox that feeds
 * it. Each conversation opens, and acts, in the mailbox it's in. The home keys it by place, as
 * a mailbox's list.
 */
export function CustomMailboxList({ box, folder }: { box: CustomBox; folder: string }) {
  const { members, look } = box;
  const router = useRouter();
  const groupByDay = usePreference("otter:group-messages-by-day") !== "false";
  const fullWidth = usePreference("otter:full-width-rows") === "true";
  const stars = customStars(box);
  const messages = useCombinedMessages(customFolderRules(members, folder));
  const [collapsed, setCollapsed] = useState<Set<number>>(() => new Set());
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const title = customFolderName(folder, stars);

  const loaded = messages.data?.pages.flatMap((page) => page.messages) ?? [];
  const all = unreadOnly ? loaded.filter(unread) : loaded;
  const rows: Row[] = groupByDay
    ? groupMessagesByDay(all).flatMap(({ day, messages: entries }) => [
        { day, count: entries.length, unread: entries.filter(unread).length },
        ...(collapsed.has(day) ? [] : entries.map((message) => ({ message }))),
      ])
    : all.map((message) => ({ message }));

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

  const folderSections = useCustomFolderMenuSections({
    box,
    selected: folder,
    onPick: (id) => setPlace(look.id, id),
  });
  const folderIcon = placeIcon(folder, stars);

  return (
    <>
      <Stack.Screen options={{ title: "" }} />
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
            <Text size="xl" weight="medium" color="mutedForeground" style={{ letterSpacing: -0.4 }}>
              {getAccountDisplayName(look)}
            </Text>
          </View>
        </Stack.Toolbar.View>
      </Stack.Toolbar>
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Button
          icon="gearshape"
          accessibilityLabel="Settings"
          onPress={() => router.push("/settings")}
        />
      </Stack.Toolbar>
      <View style={{ flex: 1 }}>
        <FlashList
          data={rows}
          extraData={{ collapsed, fullWidth, folder }}
          getItemType={(item) => ("day" in item ? "day" : "thread")}
          keyExtractor={(item) =>
            "day" in item ? `day:${item.day}` : `${item.message.accountId}:${item.message.threadId}`
          }
          renderItem={({ item }) => {
            if ("day" in item)
              return (
                <DayHeader
                  day={item.day}
                  count={item.count}
                  unread={item.unread}
                  collapsed={collapsed.has(item.day)}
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
            <View style={styles.listTop}>
              <UsageCard />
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
                  <Chip text="All" selected={!unreadOnly} onPress={() => setUnreadOnly(false)} />
                  <Chip text="Unread" selected={unreadOnly} onPress={() => setUnreadOnly(true)} />
                </GlassGroup>
              </ScrollView>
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
      </View>
    </>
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
  listTop: { gap: 7, paddingHorizontal: 16 },
  filters: { paddingHorizontal: 16 },
  filterGroup: { flexDirection: "row", alignItems: "center", gap: 6 },
});
