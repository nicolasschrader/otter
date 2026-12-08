import { handle } from "../ipc.ts";
import { runs } from "../modules.ts";
import { configureAutoSync } from "../services/mail-sync.ts";
import { getSettings, updateSettings, type AppSettings } from "../services/settings-store.ts";

/** The app's settings, whichever modules run. */
export function registerSettingsHandlers(): void {
  handle("settings:get", async () => {
    try {
      return await getSettings();
    } catch (err) {
      console.log("[settings:get] error", { error: String(err) });
      throw err;
    }
  });

  handle("settings:set", async (params: unknown) => {
    const p = params as Record<string, unknown>;
    console.log("[settings:set]", {
      syncIntervalSeconds: p?.syncIntervalSeconds,
      notificationsMode: p?.notificationsMode,
    });
    try {
      const patch: Partial<AppSettings> = {};
      if (p?.syncIntervalSeconds !== undefined) {
        const raw = p.syncIntervalSeconds;
        if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0) {
          throw new Error(
            'Invalid parameter: "syncIntervalSeconds" must be a non-negative number.',
          );
        }
        patch.syncIntervalSeconds = Math.min(Math.round(raw), 24 * 60 * 60);
      }
      if (p?.notificationsMode !== undefined) {
        const mode = p.notificationsMode;
        if (mode !== "off" && mode !== "inbox" && mode !== "all") {
          throw new Error(
            'Invalid parameter: "notificationsMode" must be "off", "inbox", or "all".',
          );
        }
        patch.notificationsMode = mode;
      }
      if (p?.agentNotificationsMode !== undefined) {
        const mode = p.agentNotificationsMode;
        if (mode !== "off" && mode !== "needs-you" && mode !== "all") {
          throw new Error(
            'Invalid parameter: "agentNotificationsMode" must be "off", "needs-you", or "all".',
          );
        }
        patch.agentNotificationsMode = mode;
      }
      if (p?.calendarReminders !== undefined) {
        if (typeof p.calendarReminders !== "boolean") {
          throw new Error('Invalid parameter: "calendarReminders" must be a boolean.');
        }
        patch.calendarReminders = p.calendarReminders;
      }
      if (p?.calendarMenuBar !== undefined) {
        if (typeof p.calendarMenuBar !== "boolean") {
          throw new Error('Invalid parameter: "calendarMenuBar" must be a boolean.');
        }
        patch.calendarMenuBar = p.calendarMenuBar;
      }
      if (p?.calendarMenuBarHours !== undefined) {
        const hours = p.calendarMenuBarHours;
        if (typeof hours !== "number" || !Number.isInteger(hours) || hours < 1 || hours > 24) {
          throw new Error('Invalid parameter: "calendarMenuBarHours" must be 1 to 24 hours.');
        }
        patch.calendarMenuBarHours = hours;
      }
      if (p?.launchAtLogin !== undefined) {
        if (typeof p.launchAtLogin !== "boolean") {
          throw new Error('Invalid parameter: "launchAtLogin" must be a boolean.');
        }
        patch.launchAtLogin = p.launchAtLogin;
      }
      if (p?.dockBadgeEnabled !== undefined) {
        if (typeof p.dockBadgeEnabled !== "boolean") {
          throw new Error('Invalid parameter: "dockBadgeEnabled" must be a boolean.');
        }
        patch.dockBadgeEnabled = p.dockBadgeEnabled;
      }
      if (p?.menuBarCalendar !== undefined) {
        if (typeof p.menuBarCalendar !== "boolean") {
          throw new Error('Invalid parameter: "menuBarCalendar" must be a boolean.');
        }
        patch.menuBarCalendar = p.menuBarCalendar;
      }
      if (p?.menuBarShortcut !== undefined) {
        const shortcut = p.menuBarShortcut;
        if (shortcut !== null && (typeof shortcut !== "string" || !shortcut.trim())) {
          throw new Error('Invalid parameter: "menuBarShortcut" must be a shortcut or null.');
        }
        patch.menuBarShortcut = shortcut;
      }
      if (p?.errorReports !== undefined) {
        if (typeof p.errorReports !== "boolean") {
          throw new Error('Invalid parameter: "errorReports" must be a boolean.');
        }
        patch.errorReports = p.errorReports;
      }
      if (p?.usageAnalytics !== undefined) {
        if (typeof p.usageAnalytics !== "boolean") {
          throw new Error('Invalid parameter: "usageAnalytics" must be a boolean.');
        }
        patch.usageAnalytics = p.usageAnalytics;
      }
      const settings = await updateSettings(patch);
      if (patch.syncIntervalSeconds !== undefined && runs("mail")) {
        configureAutoSync(settings.syncIntervalSeconds);
      }
      return settings;
    } catch (err) {
      console.log("[settings:set] error", { error: String(err) });
      throw err;
    }
  });
}
