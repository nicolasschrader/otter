import type { QueryClient } from "@tanstack/react-query";

/** A page opened here: its own address on Drive's content host, and what it was. */
export type Page = { href: string; type: string };

const pageKey = (id: string, version: number | null) => ["otter-drive", "page", id, version];

/**
 * How long a page opened here opens again from its own address, with no link and nothing asked of
 * Drive: the cookie its first opening left on Drive's content host lasts four hours.
 */
const OPENED_FOR = 3.5 * 60 * 60_000;

/** The address to open a version's page from, when it was opened here within the cookie's life. */
export function openedPage(qc: QueryClient, id: string, version: number | null): Page | null {
  const query = qc.getQueryCache().find<Page | null>({ queryKey: pageKey(id, version) });
  return query && !query.isStaleByTime(OPENED_FOR) ? (query.state.data ?? null) : null;
}

/** Where a page loaded from Drive's `link`, kept when it's under the document's own address there. */
export function rememberPage(
  qc: QueryClient,
  id: string,
  version: number | null,
  link: string,
  page: Page,
): void {
  try {
    const at = new URL(page.href);
    if (at.origin !== new URL(link).origin || !at.pathname.startsWith(`/raw/a/${id}/`)) return;
  } catch {
    return;
  }
  qc.setQueryDefaults(["otter-drive", "page"], { gcTime: OPENED_FOR });
  qc.setQueryData<Page | null>(pageKey(id, version), page);
}

export function forgetPage(qc: QueryClient, id: string, version: number | null): void {
  qc.setQueryData<Page | null>(pageKey(id, version), null);
}
