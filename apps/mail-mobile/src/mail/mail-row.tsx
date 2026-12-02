import { senderFirstName, senderLabel } from "@otter/client/mail/address";
import type { MessageSummary } from "@otter/client/mail/types";
import { Icon } from "@otter/ui-native/components/icon";
import { SwipeRow, type SwipeAction } from "@otter/ui-native/components/swipe-row";
import { Text } from "@otter/ui-native/components/text";
import { alpha, useTheme } from "@otter/ui-native/theme";
import { Link, useRouter } from "expo-router";
import type { ReactNode } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { HeldRow } from "../frame/held-row.tsx";
import { mailHref, opensInCompose, type ThreadRoute } from "../frame/navigation.ts";
import { CodeCard } from "./code-card.tsx";
import { decodeEntities } from "./compose-text.ts";
import { shortMailDate } from "./format-date.ts";
import { SenderAvatar } from "./sender-avatar.tsx";
import { useVerificationCode } from "./verification-code.ts";

function writersText(names: string[]): string {
  const writers = [...new Set(names)];
  return (writers.length > 3 ? [writers[0], "…", ...writers.slice(-2)] : writers).join(", ");
}

type RowProps = {
  message: MessageSummary;
  account: string;
  label: string;
  own?: string[];
  codeAccount?: string;
  trashCode?: () => void;
  flagged?: boolean;
  fullWidth?: boolean;
  selected?: boolean;
  onSelect?: () => void;
  leading?: SwipeAction;
  trailing?: SwipeAction;
  /** What touching and holding it offers: `Link.Menu`s. */
  menu?: ReactNode;
  /** Where it opens: over the mail, or in Search's own stack. */
  route?: ThreadRoute;
  /** In a custom mailbox: the mailbox the conversation is in, by its color. */
  mailbox?: { name: string; color: string };
};

/** `codeAccount`: the row may show a sign-in code from its message, read from that account. */
export function MailRow(props: RowProps) {
  return props.codeAccount ? (
    <RowWithCode {...props} codeAccount={props.codeAccount} />
  ) : (
    <Row {...props} code={null} />
  );
}

function RowWithCode(props: RowProps & { codeAccount: string }) {
  const code = useVerificationCode(props.codeAccount, props.message);
  return <Row {...props} code={code || null} />;
}

function Row({
  message,
  account,
  label,
  own,
  code,
  trashCode,
  flagged,
  fullWidth,
  selected,
  onSelect,
  leading,
  trailing,
  menu,
  route,
  mailbox,
}: RowProps & { code: string | null }) {
  const theme = useTheme();
  const router = useRouter();
  const unread = message.threadUnread ?? message.unread;
  const draft = message.labelIds.includes("DRAFT") && label === "DRAFT";
  const senders = message.threadSenders;
  const mine = (email: string) =>
    own?.some((address) => address.toLowerCase() === email.toLowerCase());
  const lastSender = senders?.at(-1) ?? { email: message.fromEmail, name: message.fromName };
  const from = draft
    ? "Draft"
    : senders && senders.length > 1
      ? writersText(
          senders.map(({ name, email }) => (mine(email) ? "me" : senderFirstName(name, email))),
        )
      : mine(lastSender.email)
        ? "me"
        : senderLabel(lastSender.name, lastSender.email);
  const subject = message.subject || "(No subject)";
  const snippet = decodeEntities(message.snippet);
  const selecting = selected !== undefined;
  const spoken = [unread ? "Unread" : "", from, subject, snippet].filter(Boolean).join(", ");
  const href = mailHref(account, label, message, route);
  const swipes = [leading, trailing].flatMap((action) =>
    action ? [{ name: action.title, run: action.onPerform }] : [],
  );
  const content = (
    <>
      {selecting && (
        <View style={styles.select}>
          <Icon
            name={selected ? "checkmark.circle.fill" : "circle"}
            size={20}
            color={selected ? "primary" : "mutedForeground"}
          />
        </View>
      )}
      <View style={styles.avatar}>
        {unread && !draft && (
          <View style={[styles.dot, { backgroundColor: theme.colors.primary }]} />
        )}
        {draft ? (
          <View style={[styles.draft, { backgroundColor: alpha(theme.colors.foreground, 0.06) }]}>
            <Icon name="square.and.pencil" size={14} color="mutedForeground" />
          </View>
        ) : (
          <SenderAvatar
            account={message.accountId ?? account}
            email={lastSender.email}
            name={lastSender.name}
          />
        )}
      </View>
      <View style={styles.lines}>
        <View style={styles.top}>
          <Text
            style={[styles.sender, !unread && { color: alpha(theme.colors.foreground, 0.7) }]}
            size="md"
            weight={unread ? "medium" : "regular"}
            numberOfLines={1}
          >
            {from}
          </Text>
          {(message.threadStarred ?? message.starred) && (
            <Icon name={flagged ? "flag.fill" : "star.fill"} size={11} />
          )}
          {message.hasAttachments && <Icon name="paperclip" size={11} color="mutedForeground" />}
          {(message.threadCount ?? 0) > 1 && (
            <Text size="body" color="mutedForeground" tabular>
              {message.threadCount}
            </Text>
          )}
          {mailbox ? (
            <View
              accessibilityLabel={`In ${mailbox.name}`}
              style={[styles.mailbox, { backgroundColor: mailbox.color }]}
            />
          ) : null}
          <Text size="body" color="mutedForeground" tabular>
            {shortMailDate(message.date)}
          </Text>
        </View>
        <Text
          size="md"
          style={!unread && { color: alpha(theme.colors.foreground, 0.6) }}
          numberOfLines={1}
        >
          {subject}
        </Text>
        {snippet && !code ? (
          <Text size="md" color="mutedForeground" numberOfLines={1}>
            {draft ? "Draft · " : ""}
            {snippet}
          </Text>
        ) : null}
      </View>
    </>
  );

  return (
    <SwipeRow
      item={message.threadId}
      square={fullWidth}
      leading={selecting ? undefined : leading}
      trailing={selecting ? undefined : trailing}
    >
      <View
        style={[
          fullWidth && styles.fullWidth,
          { backgroundColor: theme.colors.canvas, borderBottomColor: theme.colors.border },
        ]}
      >
        <View
          pointerEvents="none"
          style={[
            styles.rowShade,
            fullWidth && styles.fullShade,
            {
              backgroundColor: alpha(
                theme.colors.foreground,
                selected ? 0.14 : unread && !draft ? 0.1 : 0,
              ),
            },
          ]}
        />
        {selecting ? (
          <RowButton label={spoken} selected={selected} onPress={onSelect}>
            {content}
          </RowButton>
        ) : (
          <HeldRow label={spoken} open={() => router.push(href)} actions={swipes}>
            <Link href={href} asChild>
              {/* Zooming into a stack inside a sheet (Search's) leaves the sheet blank on iOS. */}
              <Link.Trigger withAppleZoom={!route && !opensInCompose(label, message)}>
                <RowButton>{content}</RowButton>
              </Link.Trigger>
              {menu}
            </Link>
          </HeldRow>
        )}
        {code ? (
          <View style={styles.code}>
            <CodeCard key={code} code={code} onTrash={trashCode} />
          </View>
        ) : null}
      </View>
    </SwipeRow>
  );
}

/** The row's press, from a `Link.Trigger` (which hands it `onPress`) or while selecting. */
function RowButton({
  label,
  selected,
  onPress,
  children,
}: {
  label?: string;
  selected?: boolean;
  onPress?: () => void;
  children: ReactNode;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={selected === undefined ? undefined : { selected }}
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && { opacity: 0.65 }]}
    >
      {children}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", gap: 12, paddingLeft: 24, paddingRight: 16, paddingVertical: 10 },
  code: { marginLeft: 72, marginRight: 16, marginBottom: 10 },
  fullWidth: { borderBottomWidth: StyleSheet.hairlineWidth },
  rowShade: { position: "absolute", left: 4, right: 4, top: 1, bottom: 1, borderRadius: 8 },
  fullShade: { ...StyleSheet.absoluteFill, borderRadius: 0 },
  avatar: { paddingTop: 2, width: 36, alignItems: "center" },
  dot: { position: "absolute", top: 17, left: -13, width: 6, height: 6, borderRadius: 3 },
  draft: { width: 36, height: 36, borderRadius: 8, alignItems: "center", justifyContent: "center" },
  select: { width: 24, alignItems: "center", justifyContent: "center" },
  lines: { flex: 1, gap: 2 },
  top: { flexDirection: "row", alignItems: "center", gap: 6 },
  sender: { flex: 1 },
  mailbox: { width: 7, height: 7, borderRadius: 4 },
});
