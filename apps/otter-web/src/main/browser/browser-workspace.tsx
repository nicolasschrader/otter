import { useEffect, useId, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import {
  DndContext,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import { restrictToVerticalAxis } from "@dnd-kit/modifiers";
import {
  SortableContext,
  arrayMove,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  ArrowUpLeftIcon,
  CopyIcon,
  GlobeIcon,
  LinkIcon,
  PinIcon,
  PinOffIcon,
  PlusIcon,
  RotateCcwIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";

import { useLab } from "@otter/client/flags";
import { useLatest } from "@otter/client/use-latest";
import { addressToUrl, hostOf } from "@otter/client/web-address";
import { BrowserTabIcon, faviconFor } from "@otter/browser/ui/browser-view";
import { PageSlot } from "@otter/browser/ui/page-host";
import {
  closeTab,
  closeTabOrLeavePinned,
  duplicateTab,
  navigateTab,
  newTab,
  openTab,
  panelTabs,
  pinTab,
  pinnedBrowserTabs,
  reorderGroupTabs,
  resetPinnedTab,
  selectTab,
  togglePinTab,
  unpinTab,
  unpinnedBrowserTabs,
  useBrowser,
  type BrowserTab,
} from "@otter/browser/ui/store";
import { IconButton } from "@otter/ui/components/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@otter/ui/components/context-menu";
import { Input } from "@otter/ui/components/input";
import {
  SidebarAction,
  SidebarBody,
  SidebarSection,
  sidebarRowClassName,
} from "@otter/ui/components/sidebar";
import { toast } from "@otter/ui/components/toast";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { cn } from "@otter/ui/lib/utils";

import { AgentIcon } from "../agent/agent-icon";
import type { WorkspaceMainProps, WorkspaceProps } from "../extensions/types";
import { useCommandHandlers } from "../keybindings/dispatch";
import { ShortcutText } from "../keybindings/store";
import { closeAgentTab, takeBack } from "./browser-panel";

const FILTER_FROM = 6;

const tabTitle = (tab: BrowserTab) => tab.title || (tab.url ? hostOf(tab.url) : "New tab");

const drifted = (tab: BrowserTab) =>
  Boolean(tab.pinned && tab.pinnedUrl && tab.url && tab.url !== tab.pinnedUrl);

function copyLink(url: string): void {
  void navigator.clipboard.writeText(url).then(
    () => toast.success("Link copied"),
    () => toast.error("Couldn't copy the link"),
  );
}

/** A tab closed the module's way (⌘W): a pinned one stays and steps aside, a chat's goes from its chat too. */
export function closeBrowserTab(id: string): void {
  const tab = useBrowser.getState().tabs.find((t) => t.id === id);
  if (!tab) return;
  if (!tab.chatId) {
    closeTabOrLeavePinned(id);
    return;
  }
  closeAgentTab(tab);
  const { tabs, activeId } = useBrowser.getState();
  if (activeId === id || !tabs.some((t) => t.id === activeId))
    selectTab(panelTabs(tabs).at(-1)?.id ?? null);
}

/** The Browser's mark in the rail: solid when selected, contoured when not (Lucide's globe, ISC). */
export function BrowserModuleIcon({
  selected = true,
  className,
}: {
  selected?: boolean;
  className?: string;
}) {
  const mask = useId();
  const layer = "transition-opacity duration-200 ease-out motion-reduce:transition-none";
  const lines = (
    <>
      <path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20" />
      <path d="M2 12h20" />
    </>
  );
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      className={className}
    >
      <mask id={mask}>
        <rect width="24" height="24" fill="white" stroke="none" />
        <g stroke="black">{lines}</g>
      </mask>
      <circle
        cx="12"
        cy="12"
        r="10.5"
        fill="currentColor"
        stroke="none"
        mask={`url(#${mask})`}
        className={layer}
        style={{ opacity: selected ? 1 : 0 }}
      />
      <g className={layer} style={{ opacity: selected ? 0 : 1 }}>
        <circle cx="12" cy="12" r="10" />
        {lines}
      </g>
    </svg>
  );
}

export function BrowserSidebar({ item, go }: WorkspaceProps) {
  const tabs = useBrowser((s) => s.tabs);
  const activeId = useBrowser((s) => s.activeId);
  const [filter, setFilter] = useState("");
  const pinned = pinnedBrowserTabs(tabs);
  const unpinned = unpinnedBrowserTabs(tabs);
  const agentPages = tabs.filter((t) => t.chatId);
  const filterShown = pinned.length + unpinned.length >= FILTER_FROM;
  const query = filterShown ? filter.trim().toLowerCase() : "";
  const matches = (tab: BrowserTab) =>
    !query || tab.title.toLowerCase().includes(query) || tab.url.toLowerCase().includes(query);
  const selectedId = item ?? activeId;

  const show = (id: string) => {
    selectTab(id);
    go({ location: "tab", item: id });
  };
  const duplicate = (id: string) => {
    const copy = duplicateTab(id);
    if (copy) go({ location: "tab", item: copy });
  };
  const row = (tab: BrowserTab, trailing: ReactNode, menu: ReactNode) => (
    <TabRow
      key={tab.id}
      tab={tab}
      selected={tab.id === selectedId}
      onSelect={() => show(tab.id)}
      trailing={trailing}
      menu={
        <>
          {menu}
          {tab.url ? (
            <ContextMenuItem icon={<LinkIcon />} onClick={() => copyLink(tab.url)}>
              Copy link
            </ContextMenuItem>
          ) : null}
          <ContextMenuSeparator />
          <ContextMenuItem
            icon={<XIcon />}
            onClick={() => (tab.chatId ? closeBrowserTab(tab.id) : closeTab(tab.id))}
          >
            Close tab
          </ContextMenuItem>
        </>
      }
    />
  );

  const shownPinned = pinned.filter(matches);
  const shownUnpinned = unpinned.filter(matches);
  const shownAgent = agentPages.filter(matches);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-col pt-(--sidebar-content-inset)">
        <HintTooltip label="New tab" hint={<ShortcutText command="browser.newTab" />} side="right">
          <SidebarAction
            icon={<PlusIcon />}
            label="New tab"
            onClick={() => go({ location: "tab", item: newTab() })}
          />
        </HintTooltip>
      </div>
      {filterShown ? (
        <div className="relative shrink-0 px-(--sidebar-content-inset) pt-3">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-[calc(var(--sidebar-content-inset)+0.625rem)] mt-1.5 size-3.5 -translate-y-1/2 text-sidebar-muted-foreground" />
          <Input
            value={filter}
            placeholder="Filter tabs"
            aria-label="Filter tabs"
            className="h-7 pr-7 pl-8 text-body"
            onChange={(e) => setFilter(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Escape" || !filter) return;
              e.preventDefault();
              setFilter("");
            }}
          />
          {filter ? (
            <button
              type="button"
              aria-label="Clear filter"
              className="absolute top-1/2 right-[calc(var(--sidebar-content-inset)+0.375rem)] mt-1.5 flex size-5 -translate-y-1/2 items-center justify-center rounded text-sidebar-muted-foreground hover:text-sidebar-foreground"
              onClick={() => setFilter("")}
            >
              <XIcon className="size-3.5" />
            </button>
          ) : null}
        </div>
      ) : null}
      <SidebarBody>
        {shownPinned.length > 0 ? (
          <SidebarSection title="Pinned">
            <SortableTabs
              ids={shownPinned.map((t) => t.id)}
              disabled={Boolean(query)}
              onReorder={(order) => reorderGroupTabs(true, order)}
            >
              {shownPinned.map((tab) =>
                row(
                  tab,
                  drifted(tab) ? <ResetButton tab={tab} /> : null,
                  <>
                    {drifted(tab) ? (
                      <ContextMenuItem
                        icon={<RotateCcwIcon />}
                        onClick={() => resetPinnedTab(tab.id)}
                      >
                        Back to pinned page
                      </ContextMenuItem>
                    ) : null}
                    <ContextMenuItem icon={<PinOffIcon />} onClick={() => unpinTab(tab.id)}>
                      Unpin tab
                    </ContextMenuItem>
                    <ContextMenuItem icon={<CopyIcon />} onClick={() => duplicate(tab.id)}>
                      Duplicate tab
                    </ContextMenuItem>
                  </>,
                ),
              )}
            </SortableTabs>
          </SidebarSection>
        ) : null}
        <SidebarSection
          title="Tabs"
          action={
            unpinned.length >= 2 ? (
              <HintTooltip label="Close all tabs (pinned stay)">
                <button
                  type="button"
                  onClick={() => unpinned.forEach((tab) => closeTab(tab.id))}
                  className="flex h-6 items-center rounded-md px-1.5 text-xs font-medium text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-focus-ring"
                >
                  Clear
                </button>
              </HintTooltip>
            ) : null
          }
        >
          {shownUnpinned.length === 0 ? (
            <p className="px-(--sidebar-row-content-inset) py-1 text-body text-sidebar-muted-foreground">
              {query ? "No tabs match." : "No open tabs."}
            </p>
          ) : (
            <SortableTabs
              ids={shownUnpinned.map((t) => t.id)}
              disabled={Boolean(query)}
              onReorder={(order) => reorderGroupTabs(false, order)}
            >
              {shownUnpinned.map((tab) =>
                row(
                  tab,
                  <RowButton label="Close tab" onClick={() => closeTab(tab.id)}>
                    <XIcon />
                  </RowButton>,
                  <>
                    <ContextMenuItem icon={<PinIcon />} onClick={() => pinTab(tab.id)}>
                      Pin tab
                    </ContextMenuItem>
                    <ContextMenuItem icon={<CopyIcon />} onClick={() => duplicate(tab.id)}>
                      Duplicate tab
                    </ContextMenuItem>
                  </>,
                ),
              )}
            </SortableTabs>
          )}
        </SidebarSection>
        {shownAgent.length > 0 ? (
          <SidebarSection title="Agent pages">
            <SortableTabs ids={shownAgent.map((t) => t.id)} disabled onReorder={() => {}}>
              {shownAgent.map((tab) =>
                row(
                  tab,
                  <RowButton label="Close page" onClick={() => closeBrowserTab(tab.id)}>
                    <XIcon />
                  </RowButton>,
                  <ContextMenuItem
                    icon={<ArrowUpLeftIcon />}
                    onClick={() => {
                      takeBack(tab);
                      show(tab.id);
                    }}
                  >
                    Move to your tabs
                  </ContextMenuItem>,
                ),
              )}
            </SortableTabs>
          </SidebarSection>
        ) : null}
      </SidebarBody>
    </div>
  );
}

function SortableTabs({
  ids,
  disabled,
  onReorder,
  children,
}: {
  ids: string[];
  disabled: boolean;
  onReorder: (order: string[]) => void;
  children: ReactNode;
}) {
  // A few pixels before a drag starts, so a click still selects.
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const from = ids.indexOf(String(active.id));
    const to = ids.indexOf(String(over.id));
    if (from < 0 || to < 0) return;
    onReorder(arrayMove(ids, from, to));
  };
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={[restrictToVerticalAxis]}
      onDragEnd={onDragEnd}
    >
      <SortableContext items={ids} strategy={verticalListSortingStrategy} disabled={disabled}>
        <ul className="flex flex-col">{children}</ul>
      </SortableContext>
    </DndContext>
  );
}

function TabRow({
  tab,
  selected,
  onSelect,
  trailing,
  menu,
}: {
  tab: BrowserTab;
  selected: boolean;
  onSelect: () => void;
  trailing: ReactNode;
  menu: ReactNode;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: tab.id,
  });
  const title = tabTitle(tab);
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn("group/tab relative list-none", isDragging && "z-20 opacity-80")}
    >
      <ContextMenu>
        <ContextMenuTrigger>
          <button
            type="button"
            {...attributes}
            {...listeners}
            aria-current={selected ? "page" : undefined}
            title={tab.url ? `${title}\n${tab.url}` : title}
            onClick={onSelect}
            className={cn(
              sidebarRowClassName,
              "px-(--sidebar-row-content-inset)",
              trailing ? "pr-8" : null,
              selected
                ? "bg-sidebar-row-selected text-sidebar-foreground"
                : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
            )}
          >
            <span
              className={cn(
                "flex size-4 shrink-0 items-center justify-center",
                tab.working && "animate-pulse",
              )}
            >
              <BrowserTabIcon tab={tab} />
            </span>
            <span className="min-w-0 flex-1 truncate">{title}</span>
            {tab.chatId ? (
              <AgentIcon
                className={cn(
                  "size-3.5 shrink-0 text-sidebar-muted-foreground",
                  trailing && "group-hover/tab:invisible group-focus-within/tab:invisible",
                  tab.working && "animate-pulse text-primary",
                )}
              />
            ) : drifted(tab) ? (
              <span
                aria-hidden
                className="size-1.5 shrink-0 rounded-full bg-sidebar-muted-foreground/60 group-hover/tab:invisible group-focus-within/tab:invisible"
              />
            ) : null}
          </button>
        </ContextMenuTrigger>
        <ContextMenuContent className="min-w-52">{menu}</ContextMenuContent>
      </ContextMenu>
      {trailing ? (
        <span className="absolute inset-y-0 right-1 flex items-center opacity-0 group-hover/tab:opacity-100 group-focus-within/tab:opacity-100">
          {trailing}
        </span>
      ) : null}
    </li>
  );
}

function RowButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <HintTooltip label={label}>
      <IconButton
        label={label}
        size="icon-xs"
        className="size-5 text-sidebar-muted-foreground hover:bg-sidebar-row-active hover:text-sidebar-foreground"
        onClick={onClick}
      >
        {children}
      </IconButton>
    </HintTooltip>
  );
}

function ResetButton({ tab }: { tab: BrowserTab }) {
  return (
    <RowButton label="Back to pinned page" onClick={() => resetPinnedTab(tab.id)}>
      <RotateCcwIcon />
    </RowButton>
  );
}

export function BrowserMain({
  location,
  item,
  go,
  titleLeading,
  titleTrailing,
  closeTabRef,
}: WorkspaceMainProps & {
  /** Where ⌘W asks the module to close its tab. */
  closeTabRef?: MutableRefObject<(() => boolean) | null>;
}) {
  const tabs = useBrowser((s) => s.tabs);
  const activeId = useBrowser((s) => s.activeId);
  const routeTab = location === "tab" && item ? tabs.find((t) => t.id === item) : undefined;
  const activeTab = routeTab ?? tabs.find((t) => t.id === activeId) ?? null;
  const goRef = useLatest(go);
  const placeRef = useLatest({ location, item, routing: Boolean(routeTab) });

  // The address picks the tab; a tab gone from it (closed) leaves for the one shown now.
  const routeId = routeTab?.id;
  useEffect(() => {
    if (routeId) {
      if (useBrowser.getState().activeId !== routeId) selectTab(routeId);
      return;
    }
    if (location !== "tab") return;
    const shown = useBrowser.getState().activeId;
    goRef.current(shown ? { location: "tab", item: shown } : { location: "home" }, true);
  }, [routeId, location, goRef]);

  // A tab picked elsewhere (the side panel, a link, ⌘T from the menu) takes the address.
  const seen = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    const arriving = seen.current === undefined;
    if (!arriving && seen.current === activeId) return;
    seen.current = activeId;
    const { location, item, routing } = placeRef.current;
    if (arriving && routing) return;
    if (location === "tab" && item === activeId) return;
    if (activeId) goRef.current({ location: "tab", item: activeId }, true);
    else if (location === "tab") goRef.current({ location: "home" }, true);
  }, [activeId, goRef, placeRef]);

  useCommandHandlers({
    "browser.newTab": () => {
      go({ location: "tab", item: newTab() });
    },
  });

  useEffect(() => {
    if (!closeTabRef) return;
    closeTabRef.current = () => {
      const shown = useBrowser.getState().activeId;
      if (!shown) return false;
      closeBrowserTab(shown);
      return true;
    };
    return () => {
      closeTabRef.current = null;
    };
  }, [closeTabRef]);

  const blank = activeTab && !activeTab.url ? activeTab : null;
  const page = activeTab && activeTab.url ? activeTab : null;
  const canPin = page !== null && !page.chatId;

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <div
        data-toolbar=""
        className="drag-region flex h-(--workspace-topbar-height) shrink-0 items-center gap-2 px-4"
      >
        {titleLeading}
        {page ? (
          <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
            <BrowserTabIcon tab={page} />
          </span>
        ) : null}
        <span className="min-w-0 truncate text-sm font-medium text-foreground">
          {page ? tabTitle(page) : blank ? "New tab" : "Browser"}
        </span>
        <span className="min-w-0 flex-1" />
        {canPin ? (
          <HintTooltip label={page.pinned ? "Unpin tab" : "Pin tab"} side="bottom">
            <IconButton
              label={page.pinned ? "Unpin tab" : "Pin tab"}
              size="icon"
              className="no-drag shrink-0"
              onClick={() => togglePinTab(page.id)}
            >
              {page.pinned ? <PinOffIcon className="size-4" /> : <PinIcon className="size-4" />}
            </IconButton>
          </HintTooltip>
        ) : null}
        <HintTooltip label="New tab" hint={<ShortcutText command="browser.newTab" />} side="bottom">
          <IconButton
            label="New tab"
            size="icon"
            className="no-drag shrink-0"
            onClick={() => go({ location: "tab", item: newTab() })}
          >
            <PlusIcon className="size-4" />
          </IconButton>
        </HintTooltip>
        {titleTrailing}
      </div>
      {page ? (
        <PageSlot tabId={page.id} className="rounded-xl" />
      ) : (
        <BrowserStart key={blank?.id ?? "none"} blank={blank} go={go} />
      )}
    </div>
  );
}

/**
 * Where the module opens with no page to show (nothing open, or a new tab): an address bar,
 * and the pinned sites unless Labs keeps it blank.
 */
function BrowserStart({ blank, go }: { blank: BrowserTab | null; go: WorkspaceProps["go"] }) {
  const home = useLab("browser:new-tab-home");
  const pinned = pinnedBrowserTabs(useBrowser((s) => s.tabs));
  const inputRef = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState("");
  const focusRequest = useBrowser((s) =>
    blank && s.addressFocus?.tabId === blank.id ? s.addressFocus.seq : 0,
  );
  useEffect(() => {
    if (focusRequest) inputRef.current?.focus();
  }, [focusRequest]);

  const open = (url: string) => {
    if (blank) {
      navigateTab(blank.id, url);
      go({ location: "tab", item: blank.id });
    } else {
      go({ location: "tab", item: openTab(url) });
    }
  };
  const jump = (tab: BrowserTab) => {
    if (blank) closeTab(blank.id);
    selectTab(tab.id);
    go({ location: "tab", item: tab.id });
  };

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-2xl flex-col items-stretch gap-8 px-6 pt-[18vh] pb-12">
        <div className="relative">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-4 size-4 -translate-y-1/2 text-muted-foreground" />
          <input
            ref={inputRef}
            aria-label="Address"
            placeholder="Search or enter a URL"
            autoFocus
            spellCheck={false}
            autoComplete="off"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                e.currentTarget.blur();
              } else if (e.key === "Enter") {
                const url = addressToUrl(draft);
                if (url) open(url);
              }
            }}
            className="h-11 w-full rounded-pill bg-foreground/[0.06] pr-4 pl-11 text-sm text-foreground outline-none placeholder:text-muted-foreground hover:bg-foreground/[0.09] focus:bg-foreground/[0.09]"
          />
        </div>
        {home === "pinned" ? (
          pinned.length > 0 ? (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))] gap-2">
              {pinned.map((tab) => {
                const url = tab.pinnedUrl || tab.url;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    title={url}
                    onClick={() => jump(tab)}
                    className="flex min-w-0 cursor-pointer flex-col items-center gap-2.5 rounded-xl px-3 py-4 text-center outline-none hover:bg-foreground/[0.04] focus-visible:ring-2 focus-visible:ring-focus-ring"
                  >
                    <SiteIcon tab={tab} />
                    <span className="flex w-full min-w-0 flex-col gap-0.5">
                      <span className="truncate text-sm text-foreground">{tabTitle(tab)}</span>
                      {url ? (
                        <span className="truncate text-xs text-muted-foreground">
                          {hostOf(url)}
                        </span>
                      ) : null}
                    </span>
                  </button>
                );
              })}
            </div>
          ) : (
            <p className="text-center text-sm text-muted-foreground">
              Pin tabs from the sidebar to keep your favorite sites a click away.
            </p>
          )
        ) : null}
      </div>
    </div>
  );
}

function SiteIcon({ tab }: { tab: BrowserTab }) {
  const url = tab.pinnedUrl || tab.url;
  const src = tab.favicon ?? (url ? faviconFor(url) : null);
  const [failed, setFailed] = useState<string | null>(null);
  return (
    <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-foreground/[0.05]">
      {src && failed !== src ? (
        <img
          src={src}
          alt=""
          draggable={false}
          className="size-6 rounded-md"
          onError={() => setFailed(src)}
        />
      ) : (
        <GlobeIcon className="size-5 text-muted-foreground" />
      )}
    </span>
  );
}
