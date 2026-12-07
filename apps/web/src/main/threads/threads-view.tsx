import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useIsMutating, useQueryClient } from "@tanstack/react-query";
import { ArchiveIcon, CheckIcon, EyeOffIcon, PencilIcon } from "lucide-react";
import { Button } from "@otter/ui/components/button";
import { EmptyState } from "@otter/ui/components/empty-state";
import { ScrollArea } from "@otter/ui/components/scroll-area";
import { Toggle, ToggleGroup } from "@otter/ui/components/toggle-group";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { cn } from "@otter/ui/lib/utils";
import { mailApi } from "@otter/client/mail/api";
import {
  queryKeys,
  useCombinedCounts,
  useCombinedMessages,
  useModifyThread,
} from "@otter/client/mail/hooks";
import {
  actOn,
  ALL_PRESET,
  EMPTY_QUEUE,
  isHandled,
  mergeTriage,
  moveTo,
  presetOf,
  step,
  TRIAGE_RANGES,
  triageQueueKey,
  triageRules,
  type TriageItem,
  type TriagePreset,
} from "@otter/client/mail/triage";
import type { MailAccount } from "@otter/client/mail/types";
import { getAccountDisplayName } from "@otter/client/mail/account-style";
import { useLatest } from "@otter/client/use-latest";
import { useCommandHandlers, type CommandHandler } from "../keybindings/dispatch";
import { ShortcutText } from "../keybindings/store";
import { usePresetEditor } from "./preset-editor";
import { setThreadsLayout, useThreadPresets, useThreadsLayout } from "./presets";
import { useTriageQueue } from "./queue-store";
import { ThreadCard, type CardActions } from "./thread-card";
import { archiveThread, currentItem, markThreadRead, type TriageWriter } from "./triage-actions";
import { useSince } from "./use-since";

/**
 * The Threads tab: unread conversations from the filter's mailboxes, gone through one by one.
 * Feed lays them out under each other; Focus shows one at a time.
 */
export function ThreadsView({
  presetId,
  accounts,
  titleLeading,
  titleTrailing,
  onOpenMessage,
}: {
  presetId: string;
  accounts: MailAccount[];
  titleLeading?: ReactNode;
  titleTrailing?: ReactNode;
  onOpenMessage: (accountId: string, messageId: string) => void;
}) {
  const presets = useThreadPresets();
  const preset = presetOf(presetId, presets) ?? ALL_PRESET;
  const layout = useThreadsLayout();
  const since = useSince(preset.range);
  const rules = useMemo(() => triageRules(preset, accounts), [preset, accounts]);
  const viewId = `threads:${preset.id}`;
  const query = useCombinedMessages(rules, viewId, true, since);
  const counts = useCombinedCounts(rules, viewId, true, since);
  const writing = useIsMutating() > 0;
  const settled = query.isSuccess && !query.isFetching && !writing;

  const queueKey = triageQueueKey(preset, since);
  const queue = useTriageQueue((s) => (s.key === queueKey ? s.queue : null));
  const update = useTriageQueue((s) => s.update);
  const items = queue?.items ?? [];
  const cursor = queue?.cursor ?? null;
  const change = (fn: Parameters<typeof update>[1]) => update(queueKey, fn);

  const qc = useQueryClient();
  const modifyThread = useModifyThread();
  // `mutate` keeps its identity; an undo or redo may still write through it after the view left.
  const [writer] = useState<TriageWriter>(() => ({
    fetchThread: (accountId, threadId) =>
      qc.fetchQuery({
        queryKey: queryKeys.thread(accountId, threadId),
        queryFn: () => mailApi.getThread(accountId, threadId),
      }),
    modifyThread: modifyThread.mutate,
    holding: new Set(),
  }));

  const messages = useMemo(() => query.data?.pages.flatMap((p) => p.messages) ?? [], [query.data]);
  const complete = query.isSuccess && !query.hasNextPage;
  useEffect(() => {
    if (!query.isSuccess) return;
    const unwritten = writer.holding.size > 0;
    update(queueKey, (q) =>
      mergeTriage(q, {
        messages,
        complete,
        settled: settled && !unwritten,
        unreadOnly: preset.unreadOnly,
      }),
    );
  }, [messages, complete, settled, queueKey, preset.unreadOnly, query.isSuccess, update, writer]);
  // Skipped threads open again; handled ones still here come back as they are now.
  const startOver = () =>
    change(() =>
      mergeTriage(EMPTY_QUEUE, { messages, complete, settled, unreadOnly: preset.unreadOnly }),
    );

  const accountOf = (item: TriageItem) => item.summary.accountId ?? "";
  const markRead = (item: TriageItem) => markThreadRead(writer, queueKey, item);
  const archive = (item: TriageItem) => archiveThread(writer, queueKey, item);
  const skip = (item: TriageItem) => change((q) => actOn(q, item.key, "skipped"));
  const open = (item: TriageItem) => onOpenMessage(accountOf(item), item.summary.id);

  const actionsFor = (item: TriageItem): CardActions => ({
    onMarkRead: () => markRead(item),
    onSkip: () => skip(item),
    onArchive: () => archive(item),
    onOpen: () => open(item),
  });

  const current = items.find((i) => i.key === cursor) ?? null;
  // The store, not this render: a key right after another acts where that one moved the cursor.
  // Held keys pile up while the renderer is busy; acting on all of them would run down the queue.
  const onCurrent =
    (run: (item: TriageItem) => void): CommandHandler =>
    (e) => {
      if (e.repeat && performance.now() - e.timeStamp > 80) return;
      const item = currentItem(queueKey);
      if (item) run(item);
      return item !== null;
    };
  useCommandHandlers({
    "threads.next": () => change((q) => step(q, 1)),
    "threads.previous": () => change((q) => step(q, -1)),
    "threads.markRead": onCurrent(markRead),
    "threads.skip": onCurrent(skip),
    "threads.archive": onCurrent(archive),
    "threads.open": onCurrent(open),
    "threads.toggleLayout": () => setThreadsLayout(layout === "feed" ? "focus" : "feed"),
  });

  const left = items.filter((i) => !isHandled(i.state)).length;
  const done = items.length - left;
  const shown = counts.data?.threads;
  const editPreset = usePresetEditor((s) => s.open);

  let body: ReactNode;
  if (rules.length === 0) {
    body = (
      <EmptyState
        className="flex-1"
        title={
          preset.id === ALL_PRESET.id
            ? "No mailboxes to go through"
            : "None of this filter's mailboxes are on this computer"
        }
        description={
          preset.id === ALL_PRESET.id
            ? "Add a mailbox in Settings, and its unread mail shows up here."
            : "Pick mailboxes you have here, or go through all of them."
        }
        actions={
          preset.id === ALL_PRESET.id ? null : (
            <Button onClick={() => editPreset(preset)}>Edit filter</Button>
          )
        }
      />
    );
  } else if (!query.data || queue === null) {
    // Until the queue holds the first pages, nothing is "caught up" yet.
    body = query.isError ? (
      <EmptyState
        className="flex-1"
        title="Couldn't load your mail"
        description="Your mailboxes didn't answer. Try again in a moment."
        actions={<Button onClick={() => void query.refetch()}>Try again</Button>}
      />
    ) : (
      <Loading />
    );
  } else if (layout === "focus") {
    body = (
      <Focus
        item={current}
        account={accounts.find((a) => a.id === current?.summary.accountId)}
        actions={current ? actionsFor(current) : null}
        skipped={items.filter((i) => i.state === "skipped").length}
        hasMore={query.hasNextPage}
        onLoadMore={() => void query.fetchNextPage()}
        onStartOver={startOver}
        caughtUp={<CaughtUp preset={preset} onEdit={() => editPreset(preset)} />}
      />
    );
  } else {
    body = (
      <Feed
        items={items}
        cursor={cursor}
        accounts={accounts}
        actionsFor={actionsFor}
        onFocus={(key) => change((q) => moveTo(q, key))}
        hasMore={query.hasNextPage}
        loadingMore={query.isFetchingNextPage}
        lastPageEmpty={(query.data.pages.at(-1)?.messages.length ?? 0) === 0}
        onLoadMore={() => void query.fetchNextPage()}
        caughtUp={<CaughtUp preset={preset} onEdit={() => editPreset(preset)} />}
      />
    );
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div
        data-toolbar=""
        className="drag-region flex h-(--workspace-topbar-height) shrink-0 items-center gap-3 px-4"
      >
        {titleLeading}
        <div className="flex min-w-0 items-baseline gap-2">
          <h1 className="truncate text-sm font-semibold text-foreground">{preset.name}</h1>
          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
            {describeProgress(shown, done, preset.unreadOnly)}
          </span>
        </div>
        <span className="min-w-0 truncate text-xs text-muted-foreground">
          {describeFilter(preset, accounts)}
        </span>
        <span className="min-w-0 flex-1" />
        {preset.id === ALL_PRESET.id ? null : (
          <Button size="sm" variant="ghost" className="no-drag" onClick={() => editPreset(preset)}>
            <PencilIcon />
            Edit filter
          </Button>
        )}
        <HintTooltip
          label="Feed or one at a time"
          hint={<ShortcutText command="threads.toggleLayout" />}
        >
          <div className="no-drag">
            <ToggleGroup
              aria-label="Layout"
              value={[layout]}
              onValueChange={(next) => {
                if (next[0]) setThreadsLayout(next[0] as "feed" | "focus");
              }}
            >
              <Toggle value="focus">Focus</Toggle>
              <Toggle value="feed">Feed</Toggle>
            </ToggleGroup>
          </div>
        </HintTooltip>
        {titleTrailing}
      </div>
      {body}
    </div>
  );
}

function describeProgress(shown: number | undefined, done: number, unreadOnly: boolean): string {
  const noun = unreadOnly ? "unread" : "in the Inbox";
  const left = shown === undefined ? "" : `${shown.toLocaleString()} ${noun}`;
  return [left, done > 0 ? `${done} done` : ""].filter(Boolean).join(" · ");
}

function describeFilter(preset: TriagePreset, accounts: MailAccount[]): string {
  const range = TRIAGE_RANGES.find((r) => r.range === preset.range)?.label ?? "";
  if (preset.mailboxes.length === 0) return range;
  const names = preset.mailboxes
    .map((id) => accounts.find((a) => a.id.toLowerCase() === id.toLowerCase()))
    .filter((a): a is MailAccount => a !== undefined)
    .map(getAccountDisplayName);
  return [range, names.join(", ")].filter(Boolean).join(" · ");
}

function Loading() {
  // Under a moment, nothing; then a quiet outline of what's coming.
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), 150);
    return () => clearTimeout(timer);
  }, []);
  if (!shown) return <div className="flex-1" />;
  return (
    <div className="mx-auto flex w-full max-w-(--reading-width) flex-col gap-4 px-6 pt-2">
      {[0, 1].map((i) => (
        <div
          key={i}
          className="h-48 animate-skeleton rounded-xl border border-border/60 bg-secondary motion-reduce:animate-none"
        />
      ))}
    </div>
  );
}

function CaughtUp({ preset, onEdit }: { preset: TriagePreset; onEdit: () => void }) {
  const range = TRIAGE_RANGES.find((r) => r.range === preset.range);
  return (
    <EmptyState
      icon={CheckIcon}
      title="You're all caught up"
      description={
        preset.range === "all"
          ? "Nothing left to go through here."
          : `Nothing left from ${range?.label.toLowerCase()}.`
      }
      actions={
        preset.id === ALL_PRESET.id ? null : (
          <Button variant="ghost" onClick={onEdit}>
            Edit filter
          </Button>
        )
      }
    />
  );
}

function Feed({
  items,
  cursor,
  accounts,
  actionsFor,
  onFocus,
  hasMore,
  loadingMore,
  lastPageEmpty,
  onLoadMore,
  caughtUp,
}: {
  items: TriageItem[];
  cursor: string | null;
  accounts: MailAccount[];
  actionsFor: (item: TriageItem) => CardActions;
  onFocus: (key: string) => void;
  hasMore: boolean;
  loadingMore: boolean;
  lastPageEmpty: boolean;
  onLoadMore: () => void;
  caughtUp: ReactNode;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!cursor) return;
    const card = scroller.current?.querySelector(`[data-thread="${CSS.escape(cursor)}"]`);
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    card?.scrollIntoView({ block: "nearest", behavior: reduce ? "auto" : "smooth" });
  }, [cursor]);

  // Near the end, the next page loads by itself, unless the last one brought nothing new: a
  // filter reaching past what's cached asks for it by hand, never in a loop.
  const end = useRef<HTMLDivElement>(null);
  const autoLoad = hasMore && !loadingMore && !lastPageEmpty;
  const loadRef = useLatest(onLoadMore);
  useEffect(() => {
    if (!autoLoad || !end.current) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) loadRef.current();
      },
      { root: scroller.current, rootMargin: "800px 0px" },
    );
    observer.observe(end.current);
    return () => observer.disconnect();
  }, [autoLoad, loadRef]);

  const anyOpen = items.some((i) => !isHandled(i.state));
  return (
    <ScrollArea
      ref={scroller}
      data-threads-scroller=""
      className="flex-1"
      viewportClassName="pb-agent-corner"
    >
      <div className="mx-auto flex w-full max-w-(--reading-width) flex-col gap-4 px-6 pt-2">
        {items.map((item) =>
          isHandled(item.state) ? (
            <HandledRow key={item.key} item={item} />
          ) : (
            <ThreadCard
              key={item.key}
              item={item}
              account={accounts.find((a) => a.id === item.summary.accountId)}
              active={item.key === cursor}
              lazy
              actions={actionsFor(item)}
              onFocus={() => onFocus(item.key)}
            />
          ),
        )}
        <div ref={end} />
        {hasMore ? (
          <Button
            variant="ghost"
            className="self-center"
            disabled={loadingMore}
            onClick={onLoadMore}
          >
            {loadingMore ? "Loading older mail…" : "Load older mail"}
          </Button>
        ) : anyOpen ? null : (
          caughtUp
        )}
      </div>
    </ScrollArea>
  );
}

const HANDLED: Record<string, { text: string; Icon: typeof CheckIcon }> = {
  read: { text: "Marked as read", Icon: CheckIcon },
  archived: { text: "Archived", Icon: ArchiveIcon },
  gone: { text: "Handled elsewhere", Icon: EyeOffIcon },
};

function HandledRow({ item }: { item: TriageItem }) {
  const { text, Icon } = HANDLED[item.state]!;
  return (
    <div className="flex min-w-0 items-center gap-2 rounded-lg px-3 py-1.5 text-sm text-muted-foreground">
      <Icon className="size-3.5 shrink-0" aria-hidden />
      <span className="shrink-0">{text}</span>
      <span className="min-w-0 truncate">· {item.summary.subject || "(no subject)"}</span>
    </div>
  );
}

function Focus({
  item,
  account,
  actions,
  skipped,
  hasMore,
  onLoadMore,
  onStartOver,
  caughtUp,
}: {
  item: TriageItem | null;
  account: MailAccount | undefined;
  actions: CardActions | null;
  skipped: number;
  hasMore: boolean;
  onLoadMore: () => void;
  onStartOver: () => void;
  caughtUp: ReactNode;
}) {
  if (!item || !actions) {
    if (hasMore)
      return (
        <EmptyState
          className="flex-1"
          title="Nothing loaded is left"
          description="Older mail in this filter hasn't loaded yet."
          actions={<Button onClick={onLoadMore}>Load older mail</Button>}
        />
      );
    if (skipped > 0)
      return (
        <EmptyState
          className="flex-1"
          icon={CheckIcon}
          title="That's everything"
          description={
            skipped === 1 ? "You skipped 1 conversation." : `You skipped ${skipped} conversations.`
          }
          actions={
            <Button variant="ghost" onClick={onStartOver}>
              Go through skipped ones
            </Button>
          }
        />
      );
    return <div className="flex flex-1 items-center justify-center">{caughtUp}</div>;
  }
  return (
    <ScrollArea className="flex-1" viewportClassName="pb-agent-corner">
      <div
        key={item.key}
        className={cn(
          "mx-auto w-full max-w-(--reading-width) px-6 pt-2",
          "animate-calendar-fade motion-reduce:animate-none",
        )}
      >
        <ThreadCard item={item} account={account} active={false} lazy={false} actions={actions} />
      </div>
    </ScrollArea>
  );
}
