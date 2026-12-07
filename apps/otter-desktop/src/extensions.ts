import calendarInvites from "@otter/extension-calendar-invites/core";
import claude from "@otter/extension-claude/desktop";
import codex from "@otter/extension-codex/desktop";
import hermes from "@otter/extension-hermes/core";
import openclaw from "@otter/extension-openclaw/core";
import otterAccounting from "@otter/extension-otter-accounting/core";
import otterDrive from "@otter/extension-otter-drive/core";
import todoist from "@otter/extension-todoist/core";
import translation from "@otter/extension-translation/core";
import varys from "@otter/extension-varys/core";
import { runsOn } from "@otter/contracts/extensions";
import type { CoreExtension } from "@otter/core";

import { appInfo } from "./backend-protocol.ts";
import { backendOS } from "./os/backend.ts";

const ALL: CoreExtension[] = [
  calendarInvites,
  translation,
  todoist,
  otterDrive,
  otterAccounting,
  hermes,
  openclaw,
  varys,
  codex,
  claude,
];

export const desktopExtensions = ALL.filter(
  (e) =>
    runsOn(e.manifest, backendOS.platform) &&
    // accounting.otterware.app isn't deployed yet: development runs only.
    (e !== otterAccounting || !appInfo().packaged),
);
