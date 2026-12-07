import calendarInvites from "@otter/extension-calendar-invites/core";
import hermes from "@otter/extension-hermes/core";
import openclaw from "@otter/extension-openclaw/core";
import otterAccounting from "@otter/extension-otter-accounting/core";
import otterDrive from "@otter/extension-otter-drive/core";
import todoist from "@otter/extension-todoist/core";
import translation from "@otter/extension-translation/core";
import varys from "@otter/extension-varys/core";
import { runsOn } from "@otter/contracts/extensions";
import type { CoreExtension } from "@otter/core";

const ALL: CoreExtension[] = [
  calendarInvites,
  translation,
  todoist,
  otterDrive,
  otterAccounting,
  hermes,
  openclaw,
  varys,
];

export const webExtensions = ALL.filter(
  (e) =>
    runsOn(e.manifest, "web") &&
    // accounting.otterware.app isn't deployed yet: development builds only.
    (e !== otterAccounting || import.meta.env.DEV),
);
