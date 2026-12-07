import { useEffect, useState } from "react";
import {
  OTTER_ACCOUNT_STATE_CHANNEL,
  type OtterAccountState,
  type OtterDevice,
} from "@otter/contracts";

import { ipc, listen } from "./bridge.ts";
import { setAccountFlags } from "./flags.ts";

export const otterApi = {
  getState: () => ipc<OtterAccountState>("otter:getState"),
  signIn: () => ipc<OtterAccountState | null>("otter:signIn"),
  cancelSignIn: () => ipc<void>("otter:cancelSignIn"),
  signOut: () => ipc<OtterAccountState>("otter:signOut"),
  listDevices: () => ipc<OtterDevice[]>("otter:listDevices"),
  signOutDevice: (token: string) => ipc<void>("otter:signOutDevice", { token }),
  deleteAccount: () => ipc<OtterAccountState>("otter:deleteAccount"),
};

function applyAccountFlags(state: OtterAccountState): void {
  setAccountFlags(
    state.user ? state.flags : undefined,
    state.user ? state.entitlements : undefined,
  );
}

/** Keeps the account's flags and entitlements (`flags.ts`) current; each app starts it once. */
export function startAccountFlags(): () => void {
  let alive = true;
  void otterApi
    .getState()
    .then((state) => {
      if (alive) applyAccountFlags(state);
    })
    .catch((err) => console.warn("Couldn't read the Otter account's flags", err));
  const off = listen(OTTER_ACCOUNT_STATE_CHANNEL, (state) =>
    applyAccountFlags(state as OtterAccountState),
  );
  return () => {
    alive = false;
    off();
  };
}

/** The Otter account core is signed in to, kept current; null until core says. */
export function useOtterAccount(): OtterAccountState | null {
  const [state, setState] = useState<OtterAccountState | null>(null);
  useEffect(() => {
    let alive = true;
    void otterApi.getState().then((next) => {
      if (alive) setState(next);
    });
    const off = listen(OTTER_ACCOUNT_STATE_CHANNEL, (next) => setState(next as OtterAccountState));
    return () => {
      alive = false;
      off();
    };
  }, []);
  return state;
}
