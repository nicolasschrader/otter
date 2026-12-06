export type ResourceKind = "mail" | "calendar";

/** What a Google or Microsoft account can be used for, each asked for at sign-in. */
export const ACCOUNT_SERVICES: readonly ResourceKind[] = ["mail", "calendar"];

/**
 * What a Google or Microsoft token's `scope` grants (consent lets people untick some), or
 * undefined when the provider didn't say. Graph's scopes may come back without their resource.
 */
export function grantedServices(scope: string | undefined): ResourceKind[] | undefined {
  if (!scope) return undefined;
  const scopes = new Set(
    scope.split(" ").map((s) => s.replace("https://graph.microsoft.com/", "")),
  );
  const granted: Record<ResourceKind, string[]> = {
    mail: ["https://mail.google.com/", "Mail.ReadWrite"],
    calendar: [
      "https://www.googleapis.com/auth/calendar.events",
      "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
      "https://www.googleapis.com/auth/calendar.freebusy",
      // Sign-ins from before Otter asked for exactly the three above.
      "https://www.googleapis.com/auth/calendar.readonly",
      "https://www.googleapis.com/auth/calendar.events.owned",
      "https://www.googleapis.com/auth/calendar",
      "Calendars.ReadWrite",
    ],
  };
  return ACCOUNT_SERVICES.filter((s) => granted[s].some((name) => scopes.has(name)));
}

/** Reads a list of services (a query parameter, a stored field); none valid: undefined, every one. */
export function parseServices(value: unknown): ResourceKind[] | undefined {
  const list = typeof value === "string" ? value.split(",") : Array.isArray(value) ? value : [];
  const services = ACCOUNT_SERVICES.filter((s) => list.includes(s));
  return services.length > 0 ? services : undefined;
}

export type AccessNeed = {
  operation: "listCalendars" | "saveSignature";
  consequence: string;
  allow: string;
};

export type ConnectionResource = {
  kind: ResourceKind;
  /** Its sign-in was granted it: one that wasn't is allowed by signing in again, asking for it too. */
  granted: boolean;
  needs: AccessNeed[];
};

export type ConnectionSummary = {
  id: string;
  provider: "google" | "microsoft" | "imap";
  label: string;
  signedIn: boolean;
  resources: ConnectionResource[];
};
