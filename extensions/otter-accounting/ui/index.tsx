import type { UiExtension } from "@otter/otter-web/extension-kit";

import { manifest } from "../manifest";
import { ReceiptTextIcon } from "lucide-react";

import { OtterAccountingDialogs, sendToAccounting } from "./dialogs";
import { AccountingGlyph, OtterAccountingIcon } from "./glyph";
import { commands, paletteSearch } from "./search";
import { OtterAccountingSettingsPane } from "./settings";
import { AccountingMain, AccountingSidebar, HOME } from "./workspace";

export default {
  manifest,
  Icon: OtterAccountingIcon,
  // accounting.otterware.app isn't deployed yet: development builds only, where the made-up one answers.
  available: () => import.meta.env.DEV,
  workspaces: [
    {
      id: "accounting",
      Icon: AccountingGlyph,
      home: HOME,
      Sidebar: AccountingSidebar,
      Main: AccountingMain,
    },
  ],
  messageActions: [
    {
      id: "otter-accounting:send",
      label: "Send to Accounting",
      menuLabel: "Send to Accounting…",
      Icon: ReceiptTextIcon,
      run: sendToAccounting,
    },
  ],
  commands,
  Dialogs: OtterAccountingDialogs,
  paletteSearch,
  Settings: OtterAccountingSettingsPane,
} satisfies UiExtension;
