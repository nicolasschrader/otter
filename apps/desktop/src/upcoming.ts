import type { MenuItemConstructorOptions } from "electron";
import { MEETING_NAMES, meetingProvider, type UpcomingEvent } from "@otter/contracts";

const endOfDay = (ms: number, days = 0) => new Date(ms).setHours(24 * (days + 1), 0, 0, 0);

const span = (ms: number) => {
  const minutes = Math.max(1, Math.ceil(ms / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return minutes % 60 ? `${hours}h ${minutes % 60}m` : `${hours}h`;
};

const short = (title: string) => (title.length > 24 ? `${title.slice(0, 23).trimEnd()}…` : title);

/** What's on now, else the next starting within `withinMs`. */
export function nextEvent(
  events: UpcomingEvent[],
  now: number,
  withinMs: number,
): UpcomingEvent | null {
  return (
    events.find((e) => e.startMs <= now && e.endMs > now) ??
    events.find((e) => e.startMs > now && e.startMs - now <= withinMs) ??
    null
  );
}

/** "Standup in 12m", "Design review · 25m left"; nothing when no meeting is that near. */
export function menuBarTitle(events: UpcomingEvent[], now: number, withinMs: number): string {
  const next = nextEvent(events, now, withinMs);
  if (!next) return "";
  return next.startMs <= now
    ? `${short(next.title)} · ${span(next.endMs - now)} left`
    : `${short(next.title)} in ${span(next.startMs - now)}`;
}

const time = (ms: number) =>
  new Date(ms).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

/** Today's events left and tomorrow's: each opens in Calendar; today's calls can be joined. */
export function menuBarItems(
  events: UpcomingEvent[],
  now: number,
  actions: { open(event: UpcomingEvent): void; join(link: string): void },
): MenuItemConstructorOptions[] {
  const today = events.filter((e) => e.endMs > now && e.startMs < endOfDay(now));
  const tomorrow = events.filter((e) => e.startMs >= endOfDay(now) && e.startMs < endOfDay(now, 1));
  const item = (event: UpcomingEvent): MenuItemConstructorOptions => ({
    label: `${time(event.startMs)}   ${event.title}`,
    click: () => actions.open(event),
  });
  return [
    { label: "Today", enabled: false },
    ...(today.length
      ? today.flatMap((event): MenuItemConstructorOptions[] => {
          const link = event.meetingLink;
          return link && /^https:\/\//i.test(link)
            ? [
                item(event),
                {
                  label: `Join ${MEETING_NAMES[meetingProvider(link)]}`,
                  click: () => actions.join(link),
                },
              ]
            : [item(event)];
        })
      : [{ label: "No more events", enabled: false }]),
    ...(tomorrow.length
      ? [
          { type: "separator" as const },
          { label: "Tomorrow", enabled: false },
          ...tomorrow.map(item),
        ]
      : []),
  ];
}
