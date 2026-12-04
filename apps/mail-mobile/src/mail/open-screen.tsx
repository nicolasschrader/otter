import { mailApi } from "@otter/client/mail/api";
import { ALL_MAIL_LABEL_ID } from "@otter/client/mail/label-names";
import { gmailWebLink } from "@otter/client/mail/web-links";
import { Spinner } from "@otter/ui-native/components/spinner";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect } from "react";
import { Linking, View } from "react-native";

import { setPlace } from "../frame/navigation.ts";

/** The conversation a Gmail link points to, in whichever of the mailboxes here has it. */
async function find(url: string) {
  const link = gmailWebLink(url);
  if (!link) return null;
  const accounts = (await mailApi.listAccounts()).filter(
    (account) =>
      (account.provider ?? "gmail") === "gmail" &&
      !account.signedOut &&
      (!link.email || account.email.toLowerCase() === link.email),
  );
  for (const account of accounts) {
    const message = await mailApi.getMessage(account.id, link.id).catch(() => null);
    if (message) {
      const label = message.labelIds.includes("INBOX") ? "INBOX" : ALL_MAIL_LABEL_ID;
      return { account: account.id, label, thread: message.threadId };
    }
    const thread = await mailApi.getThread(account.id, link.id).catch(() => []);
    if (thread.length > 0) {
      const label = thread.some((entry) => entry.labelIds.includes("INBOX"))
        ? "INBOX"
        : ALL_MAIL_LABEL_ID;
      return { account: account.id, label, thread: link.id };
    }
  }
  return null;
}

/**
 * A link to a message from another app (Otter Agents hands over Gmail's): its conversation
 * here, or the link where it would have gone when no mailbox here has it.
 */
export function OpenScreen() {
  const { url } = useLocalSearchParams<{ url: string }>();
  const router = useRouter();
  useEffect(() => {
    let active = true;
    void find(url ?? "")
      .catch(() => null)
      .then((found) => {
        if (!active) return;
        if (found) {
          setPlace(found.account, found.label);
          router.replace({ pathname: "/thread", params: found });
        } else {
          router.replace("/");
          if (url) void Linking.openURL(url).catch(() => {});
        }
      });
    return () => {
      active = false;
    };
  }, [url, router]);
  return (
    <View style={{ flex: 1, justifyContent: "center" }}>
      <Spinner />
    </View>
  );
}
