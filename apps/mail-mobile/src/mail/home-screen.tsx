import { capabilitiesOf } from "@otter/client/mail/capabilities";
import { customFolderRules, type CustomMember } from "@otter/client/mail/custom-mailboxes";
import {
  useAccountSync,
  useCombinedCounts,
  useCombinedMessages,
  useLabels,
  useMessages,
  useSyncAccountLabels,
} from "@otter/client/mail/hooks";
import type { MessageSummary } from "@otter/client/mail/types";
import { Button } from "@otter/ui-native/components/button";
import { EmptyState } from "@otter/ui-native/components/empty-state";
import { useRouter } from "expo-router";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { LayoutAnimationConfig } from "react-native-reanimated";

import {
  customStars,
  MailBar,
  MailboxesCard,
  MailPopover,
  RecentsCard,
} from "../frame/mail-bar.tsx";
import { mailHref, setPlace, usePlace } from "../frame/navigation.ts";
import {
  CustomMailboxList,
  customFolder,
  lookId,
  memberOf,
  ownFolder,
} from "./custom-mailbox-screen.tsx";
import { barIn, barOut, MailboxList, type HomeFrame } from "./mailbox-screen.tsx";
import { isCustomBox, useMailboxes, type CustomBox, type Mailbox } from "./mailboxes.ts";

const empty: MessageSummary[] = [];
const unread = (message: MessageSummary) => message.threadUnread ?? message.unread;

/** Syncs the mailbox and refreshes its lists, apart from the home: its status moves at every poll. */
function AccountSync({ accountId }: { accountId: string }) {
  useAccountSync(accountId);
  return null;
}

function MembersSync({ members }: { members: CustomMember[] }) {
  useSyncAccountLabels([...new Set(members.map(({ account }) => account.id))], true);
  return null;
}

/**
 * The mail: the place chosen, or the first mailbox on when it's gone or turned off (in Settings,
 * over it), so nothing over it is taken away.
 */
export function HomeScreen() {
  const router = useRouter();
  const place = usePlace();
  const { mailboxes, ordered } = useMailboxes();
  const enabled = mailboxes.filter((mailbox) => mailbox.enabled);
  const switcher = ordered(enabled);
  const chosen = switcher.find(({ look }) => look.id === place.account);
  const current = chosen ?? switcher[0];
  if (!current) {
    return (
      <View style={styles.off}>
        <EmptyState
          icon="tray"
          title="Every mailbox is off"
          description="Turn one on to read its mail here."
          actions={
            <Button
              title="Mailboxes"
              onPress={() => router.push("/settings/mailboxes", { withAnchor: true })}
            />
          }
        />
      </View>
    );
  }
  const label = chosen ? place.label : "INBOX";
  return (
    <Home
      current={current}
      label={isCustomBox(current) ? customFolder(label) : label}
      mailboxes={enabled}
      switcher={switcher}
    />
  );
}

/** A place's list under the bar and its cards, which stay as the place changes. */
function Home({
  current,
  label,
  mailboxes,
  switcher,
}: {
  current: Mailbox | CustomBox;
  label: string;
  mailboxes: Mailbox[];
  /** What the mailbox picker offers: the mailboxes and the custom mailboxes, in order. */
  switcher: (Mailbox | CustomBox)[];
}) {
  const router = useRouter();
  const box = isCustomBox(current) ? current : null;
  const mailbox = isCustomBox(current) ? null : current;
  const { look } = current;
  const [sheet, setSheet] = useState<"mailboxes" | "folders" | null>(null);
  const [recent, setRecent] = useState<string | null>(null);
  const [hidden, setHidden] = useState(false);
  const [selected, setSelected] = useState<Set<string> | null>(null);
  const place = `${look.id}\n${label}`;
  const [shownPlace, setShownPlace] = useState(place);
  if (shownPlace !== place) {
    setShownPlace(place);
    setSheet(null);
    setRecent(null);
    setHidden(false);
    setSelected(null);
  }
  const accountId = mailbox?.account.id ?? null;
  const alias = mailbox?.alias;
  const labels = useLabels(accountId, alias);
  const inbox = useMessages(label === "INBOX" ? accountId : null, "INBOX", alias);
  const [customInbox] = useCombinedCounts([box ? customFolderRules(box.members, "INBOX") : []]);
  const recentMessages = useMessages(recent ? accountId : null, recent ?? undefined, alias);
  const recentCustom = useCombinedMessages(
    customFolderRules(box?.members ?? [], recent ?? "INBOX"),
    recent !== null,
  );
  const writer = box ? box.members[0] && lookId(box.members[0]) : look.id;
  const inboxUnread = box
    ? Boolean(customInbox?.unread)
    : Boolean(labels.data?.find(({ id }) => id === "INBOX")?.unread) ||
      Boolean(inbox.data?.pages.some((page) => page.messages.some(unread)));
  const frame: HomeFrame = {
    folders: sheet === "folders",
    showFolders: (shown) => {
      setRecent(null);
      setSheet(shown ? "folders" : null);
    },
    hidden,
    setHidden,
    selected,
    setSelected,
  };

  function compose() {
    if (writer) router.push({ pathname: "/compose", params: { account: writer } });
  }

  function openRecent(message: MessageSummary) {
    const folder = recent ?? "INBOX";
    setRecent(null);
    setPlace(look.id, folder);
    if (!box) return router.push(mailHref(look.id, folder, message));
    const member = memberOf(box.members, message);
    if (member) router.push(mailHref(lookId(member), ownFolder(member, folder), message));
  }

  return (
    <View style={{ flex: 1 }}>
      {isCustomBox(current) ? (
        <MembersSync members={current.members} />
      ) : (
        <AccountSync accountId={current.account.id} />
      )}
      {isCustomBox(current) ? (
        <CustomMailboxList key={place} box={current} folder={label} frame={frame} />
      ) : (
        <MailboxList
          key={place}
          mailbox={current}
          label={label}
          mailboxes={mailboxes}
          frame={frame}
        />
      )}
      <MailPopover
        visible={recent !== null}
        reading={hidden}
        align={recent === "DRAFT" ? "right" : "left"}
        onClose={() => setRecent(null)}
      >
        <RecentsCard
          folder={recent ?? "INBOX"}
          messages={(box ? recentCustom : recentMessages).data?.pages[0]?.messages ?? empty}
          onOpen={openRecent}
          onCompose={() => {
            setRecent(null);
            compose();
          }}
        />
      </MailPopover>
      <MailPopover
        visible={sheet === "mailboxes"}
        reading={hidden}
        align="left"
        onClose={() => setSheet(null)}
      >
        <MailboxesCard
          mailboxes={switcher}
          current={look.id}
          onPick={(id) => {
            setSheet(null);
            setPlace(id);
          }}
          onManage={() => {
            setSheet(null);
            router.push("/settings/mailboxes", { withAnchor: true });
          }}
        />
      </MailPopover>
      <LayoutAnimationConfig skipEntering>
        {selected ? null : (
          <Animated.View
            entering={barIn}
            exiting={barOut}
            pointerEvents="box-none"
            style={StyleSheet.absoluteFill}
          >
            <MailBar
              look={look}
              stars={box ? customStars(box) : Boolean(capabilitiesOf(mailbox?.account).stars)}
              label={label}
              reading={hidden}
              unread={inboxUnread}
              onMailbox={() => {
                setRecent(null);
                setSheet(sheet === "mailboxes" ? null : "mailboxes");
              }}
              onLabel={(id) => {
                setSheet(null);
                setPlace(look.id, id);
              }}
              onFolders={() => frame.showFolders(sheet !== "folders")}
              onSearch={() => {
                if (writer) router.push({ pathname: "/search", params: { account: writer } });
              }}
              onCompose={compose}
              onSettings={() => router.push("/settings")}
              onRecents={(folder) => {
                setSheet(null);
                setRecent(folder);
              }}
            />
          </Animated.View>
        )}
      </LayoutAnimationConfig>
    </View>
  );
}

const styles = StyleSheet.create({
  off: { flex: 1, justifyContent: "center", paddingHorizontal: 24 },
});
