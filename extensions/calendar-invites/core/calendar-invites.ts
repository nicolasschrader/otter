/**
 * Calendar invitations in the reader. An invitation already in the account's
 * calendar is answered there (Google Calendar or Outlook notify the organizer).
 * Anything else can only be added to a calendar: answering by email went to
 * no-reply senders of bookings and tickets.
 */

import {
  logger,
  fromBase64,
  utf8Decode,
  providerFor,
  NoCalendarAccess,
  getAttachmentData,
  hasCachedAttachment,
  mailStore as store,
} from "@otter/core/extension-kit";
import type { RsvpResponse } from "@otter/core/extension-kit";

export type { RsvpResponse };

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
  /** A later message in the conversation changes or cancels it: that one is answered. */
  superseded: boolean;
  /** An earlier message in the conversation invited to the same event. */
  updated: boolean;
  /** The time the previous version had, when this one changed it. */
  movedFrom: { start: string | null; end: string | null } | null;
  /** An attendee's answer (METHOD:REPLY): the conversation shows it as one line. */
  reply: InviteReply | null;
};

export type CalendarInvite = InviteSummary & {
  response: RsvpResponse | "needsAction";
  calendarAccess: boolean;
  /** In the account's calendar, where Yes / No / Maybe answer it. */
  inCalendar: boolean;
  /** Added to a calendar from here. */
  added: boolean;
  htmlLink: string | null;
};

export type InviteReply = {
  name: string;
  email: string;
  you: boolean;
  response: RsvpResponse;
  comment: string | null;
  /** Exchange sends the note typed with an answer as the message's body, not in the .ics. */
  noteInBody: boolean;
};

type Added = { accountId: string; calendarId?: string; eventId: string; htmlLink: string | null };

type Prop = { name: string; params: Record<string, string>; value: string };

function unfold(ics: string): string[] {
  return ics.replace(/\r?\n[ \t]/g, "").split(/\r?\n/);
}

function parseLine(line: string): Prop | null {
  const colon = line.search(/:(?=(?:[^"]*"[^"]*")*[^"]*$)/);
  if (colon < 0) return null;
  const [head, ...paramParts] = line.slice(0, colon).split(";");
  const params: Record<string, string> = {};
  for (const part of paramParts) {
    const eq = part.indexOf("=");
    if (eq > 0) params[part.slice(0, eq).toUpperCase()] = part.slice(eq + 1).replace(/^"|"$/g, "");
  }
  return { name: head.toUpperCase(), params, value: line.slice(colon + 1) };
}

function unescapeText(value: string): string {
  return value.replace(/\\n/gi, "\n").replace(/\\([,;\\])/g, "$1");
}

function toIso(prop: Prop | undefined, zones: Zones): { iso: string | null; allDay: boolean } {
  if (!prop) return { iso: null, allDay: false };
  const v = prop.value;
  const date = v.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (date || prop.params.VALUE === "DATE") {
    const [, y, m, d] = date ?? v.match(/^(\d{4})(\d{2})(\d{2})/)!;
    return { iso: `${y}-${m}-${d}`, allDay: true };
  }
  const dt = v.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/);
  if (!dt) return { iso: null, allDay: false };
  const [, y, m, d, hh, mm, ss, z] = dt;
  const local = `${y}-${m}-${d}T${hh}:${mm}:${ss}`;
  if (z) return { iso: `${local}Z`, allDay: false };
  const zone = prop.params.TZID;
  const zoned = zone ? (inZone(local, zone) ?? inVTimezone(local, zones.get(zone))) : null;
  return { iso: zoned ?? local, allDay: false };
}

/** A wall-clock time in an IANA zone as an instant; null for zones Intl doesn't know (Windows names). */
function inZone(local: string, zone: string): string | null {
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return null;
  }
  const wall = Date.parse(`${local}Z`);
  const offset = (ms: number) => {
    const p = Object.fromEntries(format.formatToParts(ms).map((x) => [x.type, x.value]));
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - ms;
  };
  const guess = wall - offset(wall);
  return new Date(wall - offset(guess)).toISOString();
}

/**
 * A wall-clock time by the file's own VTIMEZONE: how Exchange names its zones
 * ("GMT Standard Time", Windows names Intl doesn't know). The observance in
 * force is the one whose latest onset comes before the time.
 */
function inVTimezone(local: string, observances: Observance[] | undefined): string | null {
  if (!observances?.length) return null;
  const wall = Date.parse(`${local}Z`);
  const year = new Date(wall).getUTCFullYear();
  let current: { at: number; offset: number } | null = null;
  for (const o of observances) {
    for (const at of [onset(o, year - 1), onset(o, year)]) {
      if (at !== null && at <= wall && (!current || at > current.at))
        current = { at, offset: o.offset };
    }
  }
  const offset = current?.offset ?? observances[0].offset;
  return new Date(wall - offset * 60_000).toISOString();
}

const WEEKDAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

/** When an observance starts in a year, as wall-clock ms; null before its DTSTART. */
function onset(o: Observance, year: number): number | null {
  const m = o.start.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})/);
  if (!m) return null;
  const [, y, mo, d, hh, mm, ss] = m.map(Number);
  if (year < y) return null;
  if (!o.rule) return Date.UTC(y, mo - 1, d, hh, mm, ss);
  const { month, nth, weekday } = o.rule;
  let day: number;
  if (nth > 0) {
    const first = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
    day = 1 + ((weekday - first + 7) % 7) + (nth - 1) * 7;
  } else {
    const lastDate = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const last = new Date(Date.UTC(year, month - 1, lastDate)).getUTCDay();
    day = lastDate - ((last - weekday + 7) % 7) + (nth + 1) * 7;
  }
  return Date.UTC(year, month - 1, day, hh, mm, ss);
}

function observance(props: Prop[]): Observance | null {
  const to = get(props, "TZOFFSETTO")?.value.match(/^([+-])(\d{2})(\d{2})/);
  const start = get(props, "DTSTART")?.value;
  if (!to || !start) return null;
  const offset = (to[1] === "-" ? -1 : 1) * (Number(to[2]) * 60 + Number(to[3]));
  const rrule = Object.fromEntries(
    (get(props, "RRULE")?.value ?? "").split(";").map((part) => part.split("=")),
  ) as Record<string, string | undefined>;
  const byDay = rrule.BYDAY?.match(/^([+-]?\d)?(SU|MO|TU|WE|TH|FR|SA)$/);
  const rule =
    rrule.FREQ === "YEARLY" && rrule.BYMONTH && byDay
      ? {
          month: Number(rrule.BYMONTH),
          nth: Number(byDay[1] ?? 1),
          weekday: WEEKDAYS.indexOf(byDay[2]),
        }
      : null;
  return { start, offset, rule };
}

function endOf(event: Prop[], start: { iso: string | null; allDay: boolean }, zones: Zones) {
  const end = toIso(get(event, "DTEND"), zones);
  const duration = get(event, "DURATION")?.value.match(
    /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/,
  );
  if (end.iso || !start.iso || !duration) return end;
  const [w, d, h, m, sec] = duration.slice(1).map((n) => Number(n ?? 0));
  const ms = ((((w * 7 + d) * 24 + h) * 60 + m) * 60 + sec) * 1000;
  if (!start.allDay)
    return { iso: new Date(new Date(start.iso).getTime() + ms).toISOString(), allDay: false };
  const day = new Date(`${start.iso}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() + Math.max(1, Math.round(ms / 86_400_000)));
  return { iso: day.toISOString().slice(0, 10), allDay: true };
}

type Observance = {
  start: string;
  /** Minutes east of UTC. */
  offset: number;
  rule: { month: number; nth: number; weekday: number } | null;
};
type Zones = Map<string, Observance[]>;

type ParsedIcs = {
  method: string;
  prodId: string;
  event: Prop[];
  zones: Zones;
};

function parseIcs(ics: string): ParsedIcs | null {
  let method = "";
  let prodId = "";
  const event: Prop[] = [];
  const zones: Zones = new Map();
  let zone: string | null = null;
  let props: Prop[] | null = null;
  let inEvent = false;
  for (const line of unfold(ics)) {
    const prop = parseLine(line);
    if (!prop) continue;
    const value = prop.value.toUpperCase();
    if (prop.name === "METHOD" && !inEvent) method = value;
    else if (prop.name === "PRODID" && !inEvent) prodId = prop.value;
    else if (prop.name === "BEGIN" && value === "VEVENT") {
      if (event.length > 0) break;
      inEvent = true;
    } else if (prop.name === "END" && value === "VEVENT") inEvent = false;
    else if (inEvent) event.push(prop);
    else if (prop.name === "TZID" && !props) zone = prop.value;
    else if (prop.name === "BEGIN" && (value === "STANDARD" || value === "DAYLIGHT")) props = [];
    else if (prop.name === "END" && (value === "STANDARD" || value === "DAYLIGHT")) {
      const o = zone && props ? observance(props) : null;
      if (o && zone) zones.set(zone, [...(zones.get(zone) ?? []), o]);
      props = null;
    } else if (props) props.push(prop);
  }
  return event.length > 0 ? { method, prodId, event, zones } : null;
}

const get = (event: Prop[], name: string) => event.find((p) => p.name === name);
const mailto = (value: string) =>
  value
    .replace(/^mailto:/i, "")
    .trim()
    .toLowerCase();

const icsCache = new Map<string, ParsedIcs | null>();

/** The message's invitation; with `cachedOnly`, null for a message not downloaded yet. */
async function inviteIcs(
  accountId: string,
  messageId: string,
  cachedOnly = false,
): Promise<ParsedIcs | null> {
  const key = `${accountId}:${messageId}`;
  if (icsCache.has(key)) return icsCache.get(key)!;
  const detail =
    store.getMessageDetail(accountId, messageId) ??
    (cachedOnly ? null : await providerFor(accountId).getMessage(accountId, messageId));
  if (!detail) return null;
  const part = detail.attachments.find(
    (a) => /text\/calendar|application\/ics/i.test(a.mimeType) || /\.ics$/i.test(a.filename),
  );
  if (part && cachedOnly && !(await hasCachedAttachment(accountId, messageId, part.id)))
    return null;
  let parsed: ParsedIcs | null = null;
  if (part) {
    const { base64 } = await getAttachmentData(accountId, messageId, part.id);
    parsed = parseIcs(utf8Decode(fromBase64(base64)));
  }
  icsCache.set(key, parsed);
  return parsed;
}

type Version = { date: number; start: string | null; end: string | null };

/**
 * The other versions of the same event in the conversation (same UID, not an
 * answer): an update or cancellation after this one supersedes it, and the
 * one just before is what this one changed. Unless `cachedOnly`, a message
 * with the same subject (Exchange's updates keep it) is fetched when not
 * downloaded: the web app doesn't download bodies ahead.
 */
async function versions(accountId: string, messageId: string, uid: string, cachedOnly: boolean) {
  const self = store.getMessageDetail(accountId, messageId);
  if (!self?.threadId) return { superseded: false, previous: null };
  let superseded = false;
  let previous: Version | null = null;
  for (const m of store.getThreadMessages(accountId, self.threadId)) {
    if (m.id === messageId || m.labelIds.includes("DRAFT")) continue;
    const fetch = !cachedOnly && m.subject === self.subject;
    const ics = await inviteIcs(accountId, m.id, !fetch).catch(() => null);
    if (!ics || ics.method === "REPLY" || get(ics.event, "UID")?.value !== uid) continue;
    if (m.date > self.date) superseded = true;
    else if (!previous || m.date > previous.date) {
      const start = toIso(get(ics.event, "DTSTART"), ics.zones);
      previous = { date: m.date, start: start.iso, end: endOf(ics.event, start, ics.zones).iso };
    }
  }
  return { superseded, previous };
}

const ANSWERS: Record<string, RsvpResponse> = {
  ACCEPTED: "accepted",
  DECLINED: "declined",
  TENTATIVE: "tentative",
};

function replyOf(event: Prop[], accountId: string, prodId: string): InviteReply | null {
  const attendee = event.find(
    (p) => p.name === "ATTENDEE" && ANSWERS[p.params.PARTSTAT?.toUpperCase() ?? ""],
  );
  if (!attendee) return null;
  const email = mailto(attendee.value);
  const comment = get(event, "COMMENT")?.value ?? attendee.params["X-RESPONSE-COMMENT"];
  return {
    name: attendee.params.CN ?? "",
    email,
    you: email === accountId.toLowerCase(),
    response: ANSWERS[attendee.params.PARTSTAT!.toUpperCase()],
    comment: comment ? unescapeText(comment).trim() || null : null,
    noteInBody: /microsoft/i.test(prodId),
  };
}

const addedKey = (accountId: string, uid: string) => `invite-added:${accountId}:${uid}`;

/**
 * What the message's invitation says and how it sits in its conversation, without asking the
 * calendar; with `cachedOnly`, null for a message not downloaded yet.
 */
export async function readInvite(
  accountId: string,
  messageId: string,
  cachedOnly = false,
): Promise<InviteSummary | null> {
  const ics = await inviteIcs(accountId, messageId, cachedOnly);
  if (!ics) return null;
  const { event, method, zones } = ics;
  const uid = get(event, "UID")?.value;
  if (!uid) return null;
  const start = toIso(get(event, "DTSTART"), zones);
  const end = endOf(event, start, zones);
  const organizer = get(event, "ORGANIZER");
  const location = get(event, "LOCATION")?.value;
  const reply = method === "REPLY";
  const { superseded, previous } = reply
    ? { superseded: false, previous: null }
    : await versions(accountId, messageId, uid, cachedOnly);
  return {
    uid,
    method,
    summary: unescapeText(get(event, "SUMMARY")?.value ?? "(no title)"),
    start: start.iso,
    end: end.iso,
    allDay: start.allDay,
    location: location ? unescapeText(location) : null,
    organizer: organizer
      ? { name: organizer.params.CN ?? "", email: mailto(organizer.value) }
      : null,
    sequence: Number(get(event, "SEQUENCE")?.value ?? 0) || 0,
    cancelled: method === "CANCEL" || get(event, "STATUS")?.value.toUpperCase() === "CANCELLED",
    superseded,
    updated: previous !== null,
    movedFrom:
      previous && (previous.start !== start.iso || previous.end !== end.iso)
        ? { start: previous.start, end: previous.end }
        : null,
    reply: reply ? replyOf(event, accountId, ics.prodId) : null,
  };
}

export async function getInvite(
  accountId: string,
  messageId: string,
): Promise<CalendarInvite | null> {
  const invite = await readInvite(accountId, messageId);
  if (!invite) return null;
  const saved = store.getKv(addedKey(accountId, invite.uid));
  const added = saved ? (JSON.parse(saved) as Added) : null;
  const ics = (await inviteIcs(accountId, messageId))!;
  const mine = ics.event.find(
    (p) => p.name === "ATTENDEE" && mailto(p.value) === accountId.toLowerCase(),
  );
  let response: CalendarInvite["response"] =
    ANSWERS[mine?.params.PARTSTAT?.toUpperCase() ?? ""] ?? "needsAction";
  const calendar = providerFor(accountId).calendar;
  let calendarAccess = Boolean(calendar);
  let inCalendar = false;
  let htmlLink = added?.htmlLink ?? null;
  // An answer only says who answered what: nothing to look up.
  if (!invite.reply) {
    try {
      const found = await calendar?.findEvent(accountId, invite.uid);
      if (found) {
        inCalendar = true;
        response = found.response;
        htmlLink = found.htmlLink;
      }
    } catch (error) {
      if (error instanceof NoCalendarAccess) calendarAccess = false;
      else logger.info("calendar", "event lookup failed", { error: String(error) });
    }
  }
  return { ...invite, response, calendarAccess, inCalendar, added: Boolean(added), htmlLink };
}

export async function respondToInvite(
  accountId: string,
  messageId: string,
  response: RsvpResponse,
): Promise<CalendarInvite | null> {
  const ics = await inviteIcs(accountId, messageId);
  const uid = ics && get(ics.event, "UID")?.value;
  if (!ics || !uid) throw new Error("This message has no calendar invitation.");
  const answered = await providerFor(accountId).calendar?.respond(accountId, uid, response);
  if (!answered) throw new Error("This invitation isn't in your calendar.");
  logger.info("calendar", "rsvp", { response });
  return getInvite(accountId, messageId);
}

export async function addInviteToCalendar(
  accountId: string,
  messageId: string,
  target: { accountId: string; calendarId?: string },
): Promise<CalendarInvite | null> {
  const ics = await inviteIcs(accountId, messageId);
  const uid = ics && get(ics.event, "UID")?.value;
  if (!ics || !uid) throw new Error("This message has no calendar invitation.");
  const calendar = providerFor(target.accountId).calendar;
  if (!calendar) throw new Error("This mailbox has no calendar.");
  const { event, zones } = ics;
  const start = toIso(get(event, "DTSTART"), zones);
  const end = endOf(event, start, zones);
  if (!start.iso) throw new Error("This invitation has no start time.");
  const text = (name: string) => {
    const value = get(event, name)?.value;
    return value ? unescapeText(value) : undefined;
  };
  const created = await calendar.createEvent(
    target.accountId,
    {
      title: text("SUMMARY") ?? "(no title)",
      start: start.allDay ? start.iso : new Date(start.iso).toISOString(),
      ...(end.iso ? { end: end.allDay ? end.iso : new Date(end.iso).toISOString() } : {}),
      allDay: start.allDay,
      location: text("LOCATION"),
      description: text("DESCRIPTION"),
    },
    false,
    target.calendarId,
  );
  const added: Added = { ...target, eventId: created.id, htmlLink: created.htmlLink };
  store.setKv(addedKey(accountId, uid), JSON.stringify(added));
  logger.info("calendar", "invite added");
  return getInvite(accountId, messageId);
}
