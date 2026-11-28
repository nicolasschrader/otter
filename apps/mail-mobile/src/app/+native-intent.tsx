import { composeHref } from "../mail/mailto.ts";

/** A mailto: link from another app opens a new message, from the first mailbox. */
export function redirectSystemPath({ path }: { path: string }) {
  return /^mailto:/i.test(path) ? composeHref(path) : path;
}
