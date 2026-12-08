import { useEffect, useState } from "react";
import { DEFAULT_SETTINGS, type AppSettings } from "@otter/contracts";
import { ipc } from "@otter/client/bridge";
import { Button } from "@otter/ui/components/button";
import { DraftInput } from "@otter/ui/components/input";
import { Switch } from "@otter/ui/components/switch";
import { toast } from "@otter/ui/components/toast";
import {
  SettingsResetButton,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
} from "@otter/ui/components/settings";
import {
  CALENDAR_DEFAULTS,
  setCalendarPreference,
  type CalendarPreferences,
  type MenuBarIcon,
} from "../calendar/preferences";
import { useNow } from "../calendar/time-grid";
import { fromAccelerator, toAccelerator } from "../menubar/accelerator";
import { formatClock } from "../menubar/clock-format";
import { KeyControl } from "./keybindings-pane";
import { searchableSetting } from "./settings-search";

type MenuBarSettings = Pick<AppSettings, "menuBarCalendar" | "menuBarShortcut">;

const ICON_OPTIONS: { value: MenuBarIcon; label: string }[] = [
  { value: "outline", label: "Outline" },
  { value: "filled", label: "Filled" },
  { value: "none", label: "None" },
];

const DAY_OPTIONS = Array.from({ length: 10 }, (_, days) => ({
  value: String(days),
  label: days === 0 ? "None" : days === 1 ? "The picked day" : `${days} days`,
}));

const CLOCK_PRESETS = ["EEE d MMM HH:mm", "HH:mm", "h:mm a", "EEE h:mm a", "'Week' w"];

/** Main's own settings (the tray, its shortcut), read and saved as Settings → General's are. */
function useMenuBarSettings() {
  const [settings, setSettings] = useState<MenuBarSettings | null>(null);
  useEffect(() => {
    let active = true;
    const load = () =>
      void ipc<AppSettings>("settings:get")
        .then((s) => {
          if (active)
            setSettings({ menuBarCalendar: s.menuBarCalendar, menuBarShortcut: s.menuBarShortcut });
        })
        .catch(() => {});
    load();
    const off = window.desktopBridge.on("settings:changed", load);
    return () => {
      active = false;
      off();
    };
  }, []);
  const update = (patch: Partial<MenuBarSettings>) => {
    const before = settings;
    setSettings((s) => (s ? { ...s, ...patch } : s));
    void ipc("settings:set", patch).catch((error: unknown) => {
      setSettings(before);
      toast.error(`Could not save: ${error instanceof Error ? error.message : String(error)}`);
    });
  };
  return { settings, update };
}

function reset<K extends keyof CalendarPreferences>(
  prefs: CalendarPreferences,
  key: K,
  label: string,
) {
  return prefs[key] !== CALENDAR_DEFAULTS[key] ? (
    <SettingsResetButton
      label={label}
      onClick={() => setCalendarPreference(key, CALENDAR_DEFAULTS[key])}
    />
  ) : null;
}

function ShortcutControl({
  value,
  onChange,
}: {
  value: string | null;
  onChange: (accelerator: string | null) => void;
}) {
  const [recording, setRecording] = useState(false);
  const shown = value ? fromAccelerator(value) : null;
  return (
    <>
      <KeyControl
        value={shown ?? ""}
        recording={recording}
        onRecordingChange={setRecording}
        onChange={(stroke) => {
          const accelerator = toAccelerator(stroke);
          if (accelerator) onChange(accelerator);
          else toast.error("Use ⌘, ⌃ or ⌥ with a key, so it doesn't catch your typing.");
        }}
      />
      {value && !recording ? (
        <Button size="sm" variant="ghost-muted" onClick={() => onChange(null)}>
          Clear
        </Button>
      ) : null}
    </>
  );
}

export function MenuBarSection({ prefs }: { prefs: CalendarPreferences }) {
  const { settings, update } = useMenuBarSettings();
  const now = useNow();
  const clock = prefs.menuBarClock;
  return (
    <SettingsSection title="Menu bar">
      <SettingsRow
        {...searchableSetting("menu-bar-calendar")}
        resetAction={
          settings && settings.menuBarCalendar !== DEFAULT_SETTINGS.menuBarCalendar ? (
            <SettingsResetButton
              label="menu bar calendar"
              onClick={() => update({ menuBarCalendar: DEFAULT_SETTINGS.menuBarCalendar })}
            />
          ) : null
        }
        description="Today's date at the top of your screen. Click it for the month and what's coming up."
        control={
          <Switch
            checked={settings?.menuBarCalendar ?? false}
            disabled={!settings}
            onCheckedChange={(checked) => update({ menuBarCalendar: checked })}
            aria-label="Show calendar in menu bar"
          />
        }
      />
      <SettingsRow
        {...searchableSetting("menu-bar-icon")}
        resetAction={reset(prefs, "menuBarIcon", "menu bar icon")}
        description="The day's number in a square, outlined or filled."
        control={
          <SettingsSelect
            value={prefs.menuBarIcon}
            onValueChange={(v) => setCalendarPreference("menuBarIcon", v as MenuBarIcon)}
            options={ICON_OPTIONS}
            ariaLabel="Menu bar icon"
          />
        }
      />
      <SettingsRow
        {...searchableSetting("menu-bar-month")}
        resetAction={reset(prefs, "menuBarMonth", "show month in icon")}
        control={
          <Switch
            checked={prefs.menuBarMonth}
            disabled={prefs.menuBarIcon === "none"}
            onCheckedChange={(checked) => setCalendarPreference("menuBarMonth", checked)}
            aria-label="Show month in icon"
          />
        }
      />
      <SettingsRow
        {...searchableSetting("menu-bar-weekday")}
        resetAction={reset(prefs, "menuBarWeekday", "show weekday in icon")}
        control={
          <Switch
            checked={prefs.menuBarWeekday}
            disabled={prefs.menuBarIcon === "none"}
            onCheckedChange={(checked) => setCalendarPreference("menuBarWeekday", checked)}
            aria-label="Show weekday in icon"
          />
        }
      />
      <SettingsRow
        {...searchableSetting("menu-bar-clock")}
        resetAction={reset(prefs, "menuBarClock", "text beside the icon")}
        description={
          <>
            {clock ? (
              <>
                Shows <span className="text-foreground">{formatClock(clock, now)}</span>.{" "}
              </>
            ) : null}
            EEE weekday, d day, MMM month, y year, HH or h hour, mm minutes, ss seconds, a AM or PM,
            w week, &apos;text&apos; as written.
          </>
        }
        control={
          <DraftInput
            value={clock}
            size="sm"
            font="mono"
            placeholder="None"
            aria-label="Text beside the icon"
            onCommit={(value) => setCalendarPreference("menuBarClock", value)}
            className="w-44"
          />
        }
      >
        <div className="flex flex-wrap gap-1.5 pb-2 pt-1">
          {CLOCK_PRESETS.map((preset) => (
            <Button
              key={preset}
              size="xs"
              variant={preset === clock ? "secondary" : "outline"}
              aria-pressed={preset === clock}
              onClick={() => setCalendarPreference("menuBarClock", preset)}
            >
              {formatClock(preset, now)}
            </Button>
          ))}
        </div>
      </SettingsRow>
      <SettingsRow
        {...searchableSetting("menu-bar-meeting-dot")}
        resetAction={reset(prefs, "menuBarMeetingDot", "meeting dot")}
        description="A dot on the icon from 10 minutes before a meeting until it ends."
        control={
          <Switch
            checked={prefs.menuBarMeetingDot}
            onCheckedChange={(checked) => setCalendarPreference("menuBarMeetingDot", checked)}
            aria-label="Meeting dot"
          />
        }
      />
      <SettingsRow
        {...searchableSetting("menu-bar-agenda-days")}
        resetAction={reset(prefs, "menuBarAgendaDays", "days in agenda")}
        description="The events under the month, from the day you pick."
        control={
          <SettingsSelect
            value={String(prefs.menuBarAgendaDays)}
            onValueChange={(v) => setCalendarPreference("menuBarAgendaDays", Number(v))}
            options={DAY_OPTIONS}
            ariaLabel="Days in agenda"
          />
        }
      />
      <SettingsRow
        {...searchableSetting("menu-bar-week-numbers")}
        resetAction={reset(prefs, "menuBarWeekNumbers", "week numbers")}
        description="Each week's number beside it in the month."
        control={
          <Switch
            checked={prefs.menuBarWeekNumbers}
            onCheckedChange={(checked) => setCalendarPreference("menuBarWeekNumbers", checked)}
            aria-label="Week numbers"
          />
        }
      />
      <SettingsRow
        {...searchableSetting("menu-bar-chime")}
        resetAction={reset(prefs, "menuBarChime", "hourly chime")}
        description="A soft sound at the start of every hour."
        control={
          <Switch
            checked={prefs.menuBarChime}
            onCheckedChange={(checked) => setCalendarPreference("menuBarChime", checked)}
            aria-label="Hourly chime"
          />
        }
      />
      <SettingsRow
        {...searchableSetting("menu-bar-shortcut")}
        description="Opens and closes the menu bar calendar from any app."
        control={
          <ShortcutControl
            value={settings?.menuBarShortcut ?? null}
            onChange={(menuBarShortcut) => update({ menuBarShortcut })}
          />
        }
      />
    </SettingsSection>
  );
}
