import { create } from "zustand";
import type { Repeat } from "./api";
import { startOfDay } from "./dates";
import type { Teammate } from "./preferences";

const TEAM_KEY = "calendar:team";

function readTeam(): Teammate[] {
  try {
    const value = JSON.parse(localStorage.getItem(TEAM_KEY) ?? "[]");
    return Array.isArray(value)
      ? value.filter((t) => typeof t?.email === "string" && typeof t?.name === "string")
      : [];
  } catch {
    return [];
  }
}

function saveTeam(team: Teammate[]): { team: Teammate[] } {
  localStorage.setItem(TEAM_KEY, JSON.stringify(team));
  return { team };
}

export type DraftEvent = {
  accountId: string;
  calendarId: string;
  startMs: number;
  endMs: number;
  allDay: boolean;
  title?: string;
  repeat?: Repeat;
};

export type Selection = { accountId: string; calendarId: string; id: string } | { draft: true };

type CalendarState = {
  /** The day the view is around; scrolled sideways (`free`), the week's first day shown. */
  date: Date;
  free: boolean;
  /** Mid-scroll, the first day passing by (the mini month and the title follow it). */
  peek: Date | null;
  /** A day to glide to (Today, the mini month); the view takes it and clears it. */
  target: Date | null;
  /** People looked at for now (⌘P), until Esc. */
  team: Teammate[];
  /** The person picker, open to add to a team, or (null) to look at someone for now. */
  picking: { teamId: string | null } | null;
  selection: Selection | null;
  draft: DraftEvent | null;
  agenda: string | null;
  /** An event to open once the view has glided to it. */
  reveal: Selection | null;
  setDate: (date: Date) => void;
  /** Scrolled to: the week starts on this day, not the locale's first. */
  setStart: (date: Date) => void;
  setPeek: (date: Date | null) => void;
  goTo: (date: Date) => void;
  addTeammate: (teammate: Teammate) => void;
  clearTeam: () => void;
  setPicking: (picking: { teamId: string | null } | null) => void;
  select: (selection: Selection | null) => void;
  setDraft: (draft: DraftEvent | null) => void;
  setAgenda: (key: string | null) => void;
  show: (event: { accountId: string; calendarId: string; id: string; startMs: number }) => void;
};

export const useCalendar = create<CalendarState>((set) => ({
  date: startOfDay(new Date()),
  free: false,
  peek: null,
  target: null,
  team: readTeam(),
  picking: null,
  selection: null,
  draft: null,
  agenda: null,
  reveal: null,
  setDate: (date) => set({ date: startOfDay(date), free: false, peek: null, target: null }),
  setStart: (date) => set({ date: startOfDay(date), free: true, peek: null }),
  setPeek: (peek) => set({ peek }),
  goTo: (date) => set({ target: startOfDay(date) }),
  addTeammate: (teammate) =>
    set((s) =>
      s.team.some((t) => t.email.toLowerCase() === teammate.email.toLowerCase())
        ? s
        : saveTeam([...s.team, teammate]),
    ),
  clearTeam: () => set(saveTeam([])),
  setPicking: (picking) => set({ picking }),
  select: (selection) =>
    set((s) => ({ selection, draft: selection && "draft" in selection ? s.draft : null })),
  setDraft: (draft) => set({ draft, selection: draft ? { draft: true } : null }),
  setAgenda: (agenda) => set({ agenda }),
  show: ({ accountId, calendarId, id, startMs }) =>
    set({
      target: startOfDay(new Date(startMs)),
      reveal: { accountId, calendarId, id },
      draft: null,
    }),
}));
