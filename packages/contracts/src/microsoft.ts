import { ACCOUNT_SERVICES, type ResourceKind } from "./connections.ts";

/** What a Microsoft sign-in asks for: who it is and a refresh token, then each chosen service's scopes. */
export function outlookScopes(services: readonly ResourceKind[] = ACCOUNT_SERVICES): string[] {
  return [
    "openid",
    "email",
    "profile",
    // A refresh token, so the mailbox stays signed in.
    "offline_access",
    "https://graph.microsoft.com/User.Read",
    ...(services.includes("mail")
      ? [
          "https://graph.microsoft.com/Mail.ReadWrite",
          "https://graph.microsoft.com/Mail.Send",
          "https://graph.microsoft.com/MailboxSettings.ReadWrite",
        ]
      : []),
    ...(services.includes("calendar") ? ["https://graph.microsoft.com/Calendars.ReadWrite"] : []),
  ];
}

export const OUTLOOK_SCOPES = outlookScopes();

export const MICROSOFT_AUTHORITY = "https://login.microsoftonline.com/common/oauth2/v2.0";

export const MICROSOFT_CONSUMER_TENANT = "9188040d-6c67-4c5b-b112-36a304b66dad";
