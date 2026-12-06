import * as os from "node:os";

import type { BackendOS } from "../types.ts";
import { appleTranslator } from "./translator.ts";

export const macBackend: BackendOS = {
  platform: "mac",
  deviceName: () => os.hostname().replace(/\.local$/, ""),
  environment: () => `macOS (Darwin ${os.release()}, ${os.arch()})`,
  translator: appleTranslator,
};
