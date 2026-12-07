import type { UiExtension } from "@otter/otter-web/extension-kit";

import { manifest } from "../manifest";
import { ReceiptTextIcon } from "lucide-react";

import { OtterAccountingDialogs } from "./dialogs";
import { sendToAccounting } from "./proof-dialogs";
import { AccountingGlyph, OtterAccountingIcon } from "./glyph";
import { commands, paletteSearch } from "./search";
import { OtterAccountingSettingsPane } from "./settings";
import { AccountingSidebar } from "./sidebar";
import { AccountingMain, HOME } from "./workspace";

export default {
  manifest,
  Icon: OtterAccountingIcon,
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
