import { track } from "@otter/client/usage";
import { task } from "@otter/otter-web/extension-kit";

export type RsvpResponse = "accepted" | "declined" | "tentative";

export type InviteReply = {
  name: string;
  email: string;
  you: boolean;
  response: RsvpResponse;
  comment: string | null;
  noteInBody: boolean;
};

export type InviteSummary = {
  uid: string;
  method: string;
  summary: string;
  start: string | null;
  end: string | null;
  allDay: boolean;
  location: string | null;
  organizer: { name: string; email: string } | null;
  sequence: number;
  cancelled: boolean;
  superseded: boolean;
  updated: boolean;
  movedFrom: { start: string | null; end: string | null } | null;
  reply: InviteReply | null;
};

export type CalendarInvite = InviteSummary & {
  response: RsvpResponse | "needsAction";
  calendarAccess: boolean;
  inCalendar: boolean;
  added: boolean;
  htmlLink: string | null;
};

export const invitesApi = {
  readInvite: (
    accountId: string,
    messageId: string,
    cachedOnly: boolean,
  ): Promise<InviteSummary | null> =>
    task("calendar:readInvite", { accountId, messageId, cachedOnly }),

  getCalendarInvite: (accountId: string, messageId: string): Promise<CalendarInvite | null> =>
    task("calendar:getInvite", { accountId, messageId }),

  respondToInvite: (
    accountId: string,
    messageId: string,
    response: RsvpResponse,
  ): Promise<CalendarInvite | null> => {
    track("plugin_used", { plugin: "calendar-invites", action: response });
    return task("calendar:respond", { accountId, messageId, response });
  },

  addInvite: (
    accountId: string,
    messageId: string,
    target: { accountId: string; calendarId: string },
  ): Promise<CalendarInvite | null> =>
    task("calendar:addInvite", {
      accountId,
      messageId,
      targetAccountId: target.accountId,
      calendarId: target.calendarId,
    }),
};
