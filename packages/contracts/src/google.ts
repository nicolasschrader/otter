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
          // Events on any calendar the user can edit, shared ones too: create, change,
          // delete, answer invitations in place, and their changes (events.watch).
          "https://www.googleapis.com/auth/calendar.events",
          // Every calendar on the user's list (shared, followed: birthdays, holidays),
          // with its color and default reminders.
          "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
          // Teammates' busy times (⌘P, saved teams: freeBusy.query).
          "https://www.googleapis.com/auth/calendar.freebusy",
        ]
      : []),
  ];
}

export const GMAIL_SCOPES = gmailScopes();
