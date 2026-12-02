/** A timed event of today's or tomorrow's on your own calendars that are shown: the Mac's menu bar lists them. */
export type UpcomingEvent = {
  title: string;
  startMs: number;
  endMs: number;
  meetingLink: string | null;
  /** The event, to open in Calendar. */
  ref: { accountId: string; calendarId: string; id: string; startMs: number };
};
