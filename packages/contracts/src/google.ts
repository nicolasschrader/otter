import { ACCOUNT_SERVICES, type ResourceKind } from "./connections.ts";

export const GMAIL_MAIL_SCOPE = "https://mail.google.com/";

/** What a Google sign-in asks for: who it is, then each chosen service's scopes. */
export function gmailScopes(services: readonly ResourceKind[] = ACCOUNT_SERVICES): string[] {
  return [
    "openid",
    "email",
    "profile",
    ...(services.includes("mail")
      ? [
          GMAIL_MAIL_SCOPE,
          // People API, for sender avatars. Tokens issued before these scopes were
          // added simply 403 on People calls (the avatar cascade skips to Gravatar);
          // re-adding the account upgrades its consent in place.
          "https://www.googleapis.com/auth/contacts.readonly",
          "https://www.googleapis.com/auth/contacts.other.readonly",
          "https://www.googleapis.com/auth/gmail.settings.basic",
        ]
      : []),
    ...(services.includes("calendar")
      ? [
          // Answering invitations in place: events on calendars the user owns (the
          // invitation's copy on their primary calendar). Tokens granted the broader
          // calendar.events before work the same; older tokens lack both: RSVP then
          // falls back to an email reply; re-adding the account upgrades it.
          "https://www.googleapis.com/auth/calendar.events.owned",
          // The calendar's list and every calendar on it (shared, followed: birthdays,
          // holidays), and teammates' availability. Older tokens see only the primary
          // calendar, and no teammates, until the mailbox signs in again.
          "https://www.googleapis.com/auth/calendar.readonly",
        ]
      : []),
  ];
}

export const GMAIL_SCOPES = gmailScopes();
