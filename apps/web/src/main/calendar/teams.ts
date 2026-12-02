import {
  calendarPreferences,
  setCalendarPreference,
  type Team,
  type Teammate,
} from "./preferences";

const save = (teams: Team[]) => setCalendarPreference("teams", teams);
const teams = () => calendarPreferences().teams;

export function addTeam(name: string, members: Teammate[] = []): string {
  const id = crypto.randomUUID();
  save([...teams(), { id, name, members }]);
  return id;
}

export const renameTeam = (id: string, name: string) =>
  save(teams().map((t) => (t.id === id ? { ...t, name } : t)));

export const removeTeam = (id: string) => save(teams().filter((t) => t.id !== id));

export function addToTeam(teamId: string, teammate: Teammate): void {
  const same = (t: Teammate) => t.email.toLowerCase() === teammate.email.toLowerCase();
  save(
    teams().map((t) =>
      t.id !== teamId || t.members.some(same) ? t : { ...t, members: [...t.members, teammate] },
    ),
  );
}

export const removeFromTeam = (teamId: string, email: string) =>
  save(
    teams().map((t) =>
      t.id === teamId ? { ...t, members: t.members.filter((m) => m.email !== email) } : t,
    ),
  );
