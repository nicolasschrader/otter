import { gmailWebLink } from "@otter/client/mail/web-links";
import * as Linking from "expo-linking";

function mailScheme() {
  return Linking.resolveScheme({ isSilent: true }).endsWith(".dev")
    ? "dev.otterware.mail.dev"
    : "dev.otterware.mail";
}

/** A Gmail link opens its conversation in Otter Mail when it's installed. False: it isn't. */
export async function openInMail(href: string): Promise<boolean> {
  if (!gmailWebLink(href)) return false;
  return Linking.openURL(`${mailScheme()}://open?url=${encodeURIComponent(href)}`).then(
    () => true,
    () => false,
  );
}
