import { useSyncExternalStore } from "react";
import { NO_FILTERS, currentWorkspace, placeOf, type Filters } from "../shared/filters";
import { useAccountingStatus, useOverview, useWorkspaces } from "../shared/hooks";

let filters: Filters = NO_FILTERS;
const listeners = new Set<() => void>();

export function setFilters(patch: Partial<Filters>) {
  filters = { ...filters, ...patch };
  for (const listener of listeners) listener();
}

export function useFilters(): Filters {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    () => filters,
  );
}

export function usePlace(location: string) {
  const status = useAccountingStatus();
  const connected = status.data?.connected === true;
  const workspaces = useWorkspaces(connected);
  const place = placeOf(location);
  const workspace = currentWorkspace(workspaces.data ?? [], place);
  const overview = useOverview(workspace?.id);
  const account = overview.data?.accounts.find((a) => a.id === place.account) ?? null;
  return {
    signedOut: status.data !== undefined && !connected,
    workspaces: workspaces.data ?? [],
    workspace,
    overview: overview.data,
    account,
    forecast: place.forecast,
    loading:
      status.isPending ||
      (connected && (workspaces.isPending || (workspace && overview.isPending))),
    error:
      (workspaces.data ? null : workspaces.error) ??
      (overview.data ? null : overview.error) ??
      null,
  };
}
