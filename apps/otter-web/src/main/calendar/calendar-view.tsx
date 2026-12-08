import { useEffect, useRef, type ReactNode } from "react";
import { useRouter, useRouterState } from "@tanstack/react-router";
import { CheckIcon, ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { useLatest } from "@otter/client/use-latest";
import { AllowAccessButton } from "../mail/allow-access";
import { getAccountDisplayName } from "@otter/client/mail/account-style";
import { isModClick } from "../keybindings/keys";
import { isTypingTarget } from "../mail/keyboard";
import type { MailAccount } from "@otter/client/mail/types";
import { useAccounts } from "@otter/client/mail/hooks";
import {
  calendarKey,
  personKey,
  useCachedEvent,
  hasGuests,
  useCalendarActions,
  useCalendarEvents,
  useSyncWhileShown,
  useTeamEvents,
} from "./api";
import { useCalendar } from "./calendar-store";
import { useCalendarPreferences } from "./preferences";
import {
  addDays,
  dayKey,
  monthTitle,
  sameDay,
  startOfDay,
  startOfWeek,
  step,
  stepDays,
  visibleDays,
  weekNumber,
  weekStart,
  type CalendarMode,
} from "./dates";
import { AgendaDrawer } from "./agenda";
import { EventPanel } from "./event-panel";
import { TeamPicker } from "./team-picker";
import { addToTeam } from "./teams";
import { defaultCalendarOf, useCalendars } from "./calendars";
import { MonthGrid } from "./month-grid";
import { TimeGrid } from "./time-grid";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@otter/ui/components/dropdown-menu";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { Button, IconButton } from "@otter/ui/components/button";

export const CALENDAR_MODES: { mode: CalendarMode; label: string }[] = [
  { mode: "day", label: "Day" },
  { mode: "week", label: "Week" },
  { mode: "month", label: "Month" },
];

function CalendarTitle({
  mode,
  date,
  first: shown,
  visibleCount,
  weekends,
  firstWeekday,
  showWeekNumbers,
}: {
  mode: CalendarMode;
  date: Date;
  first: Date;
  visibleCount: number;
  weekends: boolean;
  firstWeekday: number;
  showWeekNumbers: boolean;
}) {
  const peek = useCalendar((s) => s.peek);
  const first = peek ?? shown;
  const weekBadge = (() => {
    if (!showWeekNumbers || mode === "month") return null;
    const from = weekNumber(first, firstWeekday);
    const to =
      mode === "week"
        ? weekNumber(stepDays(first, visibleCount - 1, weekends), firstWeekday)
        : from;
    return (
      <span className="rounded-sm bg-foreground/[0.06] px-1.5 py-0.5 text-2xs font-medium tabular-nums text-muted-foreground">
        {from === to ? `W${from}` : `W${from}–W${to}`}
      </span>
    );
  })();
  if (mode === "day")
    return (
      <h1 className="flex shrink-0 items-center gap-2 text-sm font-semibold text-foreground font-reading">
        <span>
          {first.toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" })}
          <span className="ml-2 font-normal text-muted-foreground">
            {first.toLocaleDateString(undefined, { weekday: "long" })}
          </span>
        </span>
        {weekBadge}
      </h1>
    );
  const middle = mode === "week" ? addDays(first, 3) : date;
  return (
    <h1 className="flex shrink-0 items-center gap-2 text-sm font-semibold text-foreground">
      <span>{monthTitle(middle)}</span>
      {weekBadge}
    </h1>
  );
}

/** A near-black calendar color (a mailbox colored black) lifted toward the text, so it reads on a dark canvas. */
export function legible(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const luminance = 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  return luminance < 0.12 ? `color-mix(in srgb, ${hex} 45%, var(--color-foreground))` : hex;
}

/** The Calendar's day view on a day, and an event opened on it: where another window sends the main one. */
export function calendarHref(
  day: Date,
  event?: { accountId: string; calendarId: string; id: string },
): string {
  const search = new URLSearchParams({ date: dayKey(day) });
  if (event) {
    search.set("account", event.accountId);
    search.set("calendar", event.calendarId);
    search.set("event", event.id);
  }
  return `/calendar/day?${search}`;
}

/** Opens what calendarHref names, then takes it off the address. */
function useOpenedPlace() {
  const router = useRouter();
  const { pathname, search } = useRouterState({ select: (s) => s.location });
  const { date, account, calendar, event } = search as Record<string, unknown>;
  useEffect(() => {
    if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
    const [y, m, d] = date.split("-").map(Number);
    const day = new Date(y!, m! - 1, d);
    if (typeof account === "string" && typeof calendar === "string" && typeof event === "string")
      useCalendar
        .getState()
        .show({ accountId: account, calendarId: calendar, id: event, startMs: day.getTime() });
    else useCalendar.getState().goTo(day);
    router.history.replace(pathname);
  }, [router, pathname, date, account, calendar, event]);
}

function AllowCalendarAccess({ accounts }: { accounts: MailAccount[] }) {
  const names = accounts.map(getAccountDisplayName);
  return (
    <span className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
      <span className="min-w-0 truncate">
        {accounts.length === 1
          ? `${names[0]} needs your permission to show all its calendars`
          : `${names.join(", ")} need your permission to show all their calendars`}
      </span>
      {accounts.map((account) => (
        <AllowAccessButton
          key={account.id}
          account={account}
          label={accounts.length === 1 ? "Allow access" : `Allow ${getAccountDisplayName(account)}`}
          className="h-6 px-2 text-xs"
        />
      ))}
    </span>
  );
}

/** Every account's calendars, its mail on or not. */
export function CalendarView({
  mode,
  titleLeading,
  titleTrailing,
  onMode,
}: {
  mode: CalendarMode;
  titleLeading?: ReactNode;
  titleTrailing?: ReactNode;
  onMode: (mode: CalendarMode) => void;
}) {
  const accounts = useAccounts().data ?? [];
  const date = useCalendar((s) => s.date);
  const setDate = useCalendar((s) => s.setDate);
  const selection = useCalendar((s) => s.selection);
  const draft = useCalendar((s) => s.draft);
  const select = useCalendar((s) => s.select);
  const actions = useCalendarActions();
  const bodyRef = useRef<HTMLDivElement>(null);
  useSyncWhileShown();
  useOpenedPlace();

  const {
    weekStart: weekStartPref,
    showWeekends,
    showWeekNumbers,
    showDeclined,
    defaultCalendar: chosenDefault,
    teams,
  } = useCalendarPreferences();
  const firstWeekday = weekStart(weekStartPref);
  const { mailboxes: calendars, lists, listed, visible, people } = useCalendars(accounts);
  const refs = visible.map((c) => ({
    accountId: c.account.id,
    calendarId: c.info.id,
    writable: c.info.writable,
  }));
  const visibleKeys = new Set(visible.map((c) => c.key));
  const free = useCalendar((s) => s.free);
  const setStart = useCalendar((s) => s.setStart);
  const setPeek = useCalendar((s) => s.setPeek);
  const weekends = showWeekends || mode === "day";
  const days = visibleDays(mode, date, free, weekends, firstWeekday);
  const buffer = mode === "month" ? 0 : 7;
  const strip = buffer
    ? Array.from({ length: days.length + buffer * 2 }, (_, i) =>
        stepDays(days[0], i - buffer, weekends),
      )
    : days;
  const from = strip[0].getTime();
  const to = addDays(strip[strip.length - 1], 1).getTime();
  const stepGrid = useRef<((days: number) => void) | null>(null);
  const { data } = useCalendarEvents(refs, from, to);
  const picking = useCalendar((s) => s.picking);
  const setPicking = useCalendar((s) => s.setPicking);
  const peopleKeys = new Set(people.map((p) => p.key));
  const teamData = useTeamEvents(
    calendars.map((a) => a.id),
    people.map((t) => t.email),
    from,
    to,
  ).data;
  const events = [
    ...(data?.events ?? []).filter(
      (e) => visibleKeys.has(calendarKey(e)) && (showDeclined || e.response !== "declined"),
    ),
    // While the schedules of who's shown now load, the last ones stay: without who was just hidden.
    ...(teamData?.events ?? []).filter((e) => peopleKeys.has(calendarKey(e))),
  ];
  const colors = new Map<string, string>([
    ...listed.map((c): [string, string] => [c.key, c.color]),
    ...people.map((t): [string, string] => [t.key, t.color]),
  ]);
  const colorOf = (key: string) => legible(colors.get(key) ?? "#8a8a8a");
  const defaultTarget = defaultCalendarOf(visible, chosenDefault);
  const defaultCalendar = defaultTarget
    ? { accountId: defaultTarget.account.id, calendarId: defaultTarget.info.id }
    : null;

  // From the drawer, an event the grid doesn't show (a hidden calendar's, a declined one) opens too.
  const cached = useCachedEvent(selection && !("draft" in selection) ? selection : null);
  const selected =
    selection && !("draft" in selection)
      ? (events.find(
          (e) =>
            e.accountId === selection.accountId &&
            e.calendarId === selection.calendarId &&
            e.id === selection.id,
        ) ?? cached)
      : null;

  const go = (by: number) => {
    select(null);
    setDate(step(mode, date, by));
  };
  const openDay = (day: Date) => {
    select(null);
    setDate(day);
    onMode("day");
  };
  const openWeek = (day: Date) => {
    select(null);
    setDate(day);
    onMode("week");
  };

  // Today and the mini month glide there: the grid scrolls to the day, or,
  // from far off, starts a step short of it and scrolls the last step.
  const target = useCalendar((s) => s.target);
  const glide = useLatest((to: Date) => {
    const reveal = useCalendar.getState().reveal;
    select(reveal);
    const step = stepGrid.current;
    if (mode === "month" || !step) {
      setDate(to);
      useCalendar.setState({ reveal: null });
      return;
    }
    const aligned = stepDays(
      mode === "week" ? startOfWeek(to, firstWeekday) : startOfDay(to),
      0,
      weekends,
    );
    useCalendar.setState({ target: null, reveal: null });
    // Within the strip, glide there; from far off, start a step short of it.
    const at = strip.findIndex((d) => sameDay(d, aligned));
    if (at >= 0) {
      if (at !== buffer) step(at - buffer);
      return;
    }
    const lead = (aligned > days[0] ? 1 : -1) * days.length;
    setStart(stepDays(aligned, -lead, weekends));
    requestAnimationFrame(() => requestAnimationFrame(() => stepGrid.current?.(lead)));
  });
  useEffect(() => {
    // Glided already: a remount (Strict Mode's, or the panel opening Calendar) would drop the event it revealed.
    if (target && useCalendar.getState().target) glide.current(target);
  }, [target, glide]);
  const goToday = () => useCalendar.getState().goTo(new Date());

  const keys = useLatest({ go, selected, actions, select });
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (isModClick(e) && !e.altKey && e.key.toLowerCase() === "p") {
        e.preventDefault();
        useCalendar.getState().setPicking({ teamId: null });
        return;
      }
      if (
        e.key === "Escape" &&
        !e.defaultPrevented &&
        !isTypingTarget(e) &&
        !useCalendar.getState().selection &&
        useCalendar.getState().team.length
      ) {
        e.preventDefault();
        useCalendar.getState().clearTeam();
        return;
      }
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || isTypingTarget(e)) return;
      if ((e.target as HTMLElement | null)?.closest?.("[role=dialog],[role=menu]")) return;
      const k = keys.current;
      const key = e.key.toLowerCase();
      const run = (fn: () => void) => {
        e.preventDefault();
        fn();
      };
      // No single letters: they'd catch the app's own (G then I).
      if (key === "arrowright") run(() => k.go(1));
      else if (key === "arrowleft") run(() => k.go(-1));
      else if ((key === "backspace" || key === "delete") && k.selected && !k.selected.readOnly) {
        const event = k.selected;
        const mine =
          !event.organizer || event.organizer.toLowerCase() === event.accountId.toLowerCase();
        run(() => {
          k.actions.remove(event, hasGuests(event) && mine);
          k.select(null);
        });
      }
    };
    window.addEventListener("keydown", down);
    return () => window.removeEventListener("keydown", down);
  }, [keys]);

  const nameOf = (accountId: string) => {
    const account = calendars.find((a) => a.id === accountId);
    return account ? getAccountDisplayName(account) : accountId;
  };
  const failed = (data?.failed ?? []).flatMap((f) => {
    const found = listed.find((c) => c.key === calendarKey(f));
    return found && f.error !== "noAccess"
      ? [found.info.primary ? nameOf(f.accountId) : found.info.name]
      : [];
  });
  // Sign-ins from before the app read every calendar lack that permission: allowing it signs in
  // again, which upgrades the sign-in in place.
  const needsAccess = calendars.filter((account) =>
    [
      ...(lists ?? []).filter((l) => l.needsAccess).map((l) => l.accountId),
      ...(teamData?.schedules ?? [])
        .filter((s) => s.error === "noAccess" && peopleKeys.has(personKey(s.email)))
        .map((s) => s.accountId),
    ].includes(account.id),
  );
  const modeLabel = CALENDAR_MODES.find((m) => m.mode === mode)!.label;

  const agenda = useCalendar((s) => s.agenda);
  const agendaCalendar = listed.find((c) => c.key === agenda);

  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      {/* Beside the sidebar, as in Notion Calendar. */}
      {agendaCalendar ? (
        <AgendaDrawer
          key={agendaCalendar.key}
          calendar={agendaCalendar}
          color={colorOf(agendaCalendar.key)}
          titleLeading={titleLeading}
        />
      ) : null}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-calendar="">
        <div
          data-toolbar=""
          className="drag-region flex h-(--workspace-topbar-height) shrink-0 items-center gap-3 px-4"
        >
          {agendaCalendar ? null : titleLeading}
          <CalendarTitle
            mode={mode}
            date={date}
            first={days[0]}
            visibleCount={days.length}
            weekends={weekends}
            firstWeekday={firstWeekday}
            showWeekNumbers={showWeekNumbers}
          />
          {failed.length ? (
            <span className="min-w-0 truncate text-xs text-muted-foreground">
              Couldn&apos;t load {failed.join(", ")}
            </span>
          ) : null}
          {needsAccess.length ? <AllowCalendarAccess accounts={needsAccess} /> : null}
          <span className="min-w-0 flex-1" />
          <DropdownMenu>
            <DropdownMenuTrigger
              render={<Button variant="ghost" size="sm" className="no-drag gap-1 px-2" />}
            >
              {modeLabel}
              <ChevronDownIcon className="size-3.5 text-muted-foreground" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-36">
              {CALENDAR_MODES.map((m) => (
                <DropdownMenuItem
                  key={m.mode}
                  icon={m.mode === mode ? <CheckIcon /> : <span className="size-4" />}
                  onClick={() => onMode(m.mode)}
                >
                  {m.label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          <HintTooltip label="Today">
            <Button size="sm" className="no-drag" onClick={goToday}>
              Today
            </Button>
          </HintTooltip>
          <div className="no-drag flex items-center">
            <HintTooltip label="Previous" hint="←">
              <IconButton label="Previous" onClick={() => go(-1)}>
                <ChevronLeftIcon />
              </IconButton>
            </HintTooltip>
            <HintTooltip label="Next" hint="→">
              <IconButton label="Next" onClick={() => go(1)}>
                <ChevronRightIcon />
              </IconButton>
            </HintTooltip>
          </div>
          {titleTrailing}
        </div>

        <div
          ref={bodyRef}
          className="relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl"
          onPointerDown={(e) => {
            if (!(e.target as HTMLElement).closest("[data-event]")) select(null);
          }}
        >
          <div
            key={mode === "month" ? `${mode}:${from}` : mode}
            className="flex min-h-0 flex-1 flex-col animate-calendar-in motion-reduce:animate-none"
          >
            {mode === "month" ? (
              <MonthGrid
                days={days}
                columns={weekends ? 7 : 5}
                month={date.getMonth()}
                firstWeekday={firstWeekday}
                showWeekNumbers={showWeekNumbers}
                events={events}
                colorOf={colorOf}
                defaultCalendar={defaultCalendar}
                onOpenDay={openDay}
                onOpenWeek={openWeek}
              />
            ) : (
              <TimeGrid
                days={strip}
                visible={days.length}
                buffer={buffer}
                stepRef={stepGrid}
                onSettle={(shift) => setStart(strip[buffer + shift]!)}
                onPeek={(shift) => setPeek(shift ? strip[buffer + shift]! : null)}
                events={events}
                colorOf={colorOf}
                defaultCalendar={defaultCalendar}
                actions={actions}
                onOpenDay={openDay}
              />
            )}
          </div>
          {selected || (draft && selection && "draft" in selection) ? (
            <EventPanel
              containerRef={bodyRef}
              event={selected}
              draft={selected ? null : draft}
              calendars={listed}
              colorOf={colorOf}
              actions={actions}
            />
          ) : null}
          {picking ? (
            <TeamPicker
              team={picking.teamId ? teams.find((t) => t.id === picking.teamId)?.name : undefined}
              onPick={(teammate) =>
                picking.teamId
                  ? addToTeam(picking.teamId, teammate)
                  : useCalendar.getState().addTeammate(teammate)
              }
              onClose={() => setPicking(null)}
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}
