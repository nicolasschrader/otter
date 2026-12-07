import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArchiveIcon, CheckIcon, ExternalLinkIcon, SkipForwardIcon } from "lucide-react";
import { Button, IconButton } from "@otter/ui/components/button";
import { Kbd } from "@otter/ui/components/kbd";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { cn } from "@otter/ui/lib/utils";
import { getAccountColor, getAccountDisplayName } from "@otter/client/mail/account-style";
import { useThread } from "@otter/client/mail/hooks";
import type { TriageItem } from "@otter/client/mail/triage";
import type { MailAccount, MessageSummary } from "@otter/client/mail/types";
import { ShortcutText, useShortcutLabel } from "../keybindings/store";
import { ExpandedRow, useDownloadAttachment } from "../mail/message-reader";

export type CardActions = {
  onMarkRead: () => void;
  onSkip: () => void;
  onArchive: () => void;
  onOpen: () => void;
};

/**
 * One conversation: its unread messages open, the ones before folded. The messages mount only
 * once the card nears the screen (`lazy`): each loads its body, from the provider when it isn't
 * cached yet, so a page of cards mustn't ask for all of theirs at once.
 */
export function ThreadCard({
  item,
  account,
  active,
  lazy,
  actions,
  onFocus,
}: {
  item: TriageItem;
  account: MailAccount | undefined;
  active: boolean;
  lazy: boolean;
  actions: CardActions;
  onFocus?: () => void;
}) {
  const { summary } = item;
  const ref = useRef<HTMLElement>(null);
  const [near, setNear] = useState(!lazy);
  useEffect(() => {
    if (near || !ref.current) return;
    // The feed scrolls in its own box: against the window, the margin would be cut off by it.
    const root = ref.current.closest("[data-threads-scroller]");
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setNear(true);
      },
      { root, rootMargin: "600px 0px" },
    );
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [near]);

  return (
    <article
      ref={ref}
      data-thread={item.key}
      aria-current={active ? "true" : undefined}
      onPointerDown={onFocus}
      className={cn(
        "flex scroll-mt-4 flex-col overflow-hidden rounded-xl border bg-card",
        active ? "border-focus-ring/60 ring-1 ring-focus-ring/30" : "border-border/60",
      )}
    >
      <header className="flex items-start gap-3 px-6 pt-5">
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
            {account ? (
              <>
                <span
                  aria-hidden
                  className="size-1.5 shrink-0 rounded-full"
                  style={{ background: getAccountColor(account) }}
                />
                <span className="truncate">{getAccountDisplayName(account)}</span>
              </>
            ) : null}
            {item.state === "skipped" ? <span className="shrink-0">· Skipped</span> : null}
          </div>
          <h2
            className={cn(
              "mt-1 select-text text-md leading-5 font-semibold text-foreground [overflow-wrap:anywhere] font-reading margin:font-medium",
              "margin:[text-box:trim-both_cap_alphabetic]",
            )}
          >
            {summary.subject || "(no subject)"}
          </h2>
        </div>
      </header>
      {near ? (
        <Messages summary={summary} />
      ) : (
        <p className="min-h-32 px-6 py-5 text-sm leading-6 text-muted-foreground">
          {summary.snippet}
        </p>
      )}
      <ActionBar actions={actions} canMarkRead={summary.threadUnread ?? summary.unread} />
    </article>
  );
}

function Messages({ summary }: { summary: MessageSummary }) {
  const accountId = summary.accountId ?? "";
  const thread = useThread(accountId, summary.threadId);
  const download = useDownloadAttachment(accountId);
  const [unfolded, setUnfolded] = useState(false);
  const messages = (thread.data ?? [summary]).filter(
    (m) => !m.labelIds.includes("TRASH") && !m.labelIds.includes("SPAM"),
  );
  const firstUnread = messages.findIndex((m) => m.unread);
  // Read through: the latest message stands for the thread.
  const folded = unfolded ? 0 : Math.max(firstUnread >= 0 ? firstUnread : messages.length - 1, 0);
  return (
    <div className="flex flex-col divide-y divide-border/60">
      {folded > 0 ? (
        // The reader's FoldRow, with its count.
        <div className="px-3 py-1.5">
          <button
            type="button"
            onClick={() => setUnfolded(true)}
            className="flex w-full cursor-pointer items-center gap-3 rounded-xl px-3 py-1.5 text-left text-sm text-muted-foreground outline-none hover:bg-accent-surface/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-focus-ring"
          >
            <span className="flex size-9 shrink-0 items-center justify-center">
              <span className="flex size-7 items-center justify-center rounded-full border border-border/60 text-xs tabular-nums">
                {folded}
              </span>
            </span>
            {folded === 1 ? "1 earlier message" : `${folded} earlier messages`}
          </button>
        </div>
      ) : null}
      {messages.slice(folded).map((m) => (
        <ExpandedRow
          key={m.id}
          accountId={accountId}
          summary={m}
          onDownload={download}
          markReadOnView={false}
        />
      ))}
    </div>
  );
}

function ActionBar({ actions, canMarkRead }: { actions: CardActions; canMarkRead: boolean }) {
  return (
    <footer className="flex items-center gap-2 border-t border-border/60 px-4 py-2.5">
      {canMarkRead ? (
        <ActionButton
          label="Mark as read"
          command="threads.markRead"
          icon={<CheckIcon />}
          onClick={actions.onMarkRead}
        />
      ) : null}
      <ActionButton
        label="Skip"
        command="threads.skip"
        icon={<SkipForwardIcon />}
        onClick={actions.onSkip}
      />
      <ActionButton
        label="Archive"
        command="threads.archive"
        icon={<ArchiveIcon />}
        onClick={actions.onArchive}
      />
      <span className="flex-1" />
      <HintTooltip label="Open in Mail" hint={<ShortcutText command="threads.open" />}>
        <IconButton label="Open in Mail" className="rounded-pill" onClick={actions.onOpen}>
          <ExternalLinkIcon />
        </IconButton>
      </HintTooltip>
    </footer>
  );
}

function ActionButton({
  label,
  command,
  icon,
  onClick,
}: {
  label: string;
  command: "threads.markRead" | "threads.skip" | "threads.archive";
  icon: ReactNode;
  onClick: () => void;
}) {
  // As the approval card's answers: a pill with its key, when one is bound.
  const shortcut = useShortcutLabel(command);
  return (
    <Button size="sm" className={cn("rounded-pill", shortcut && "pr-1.5")} onClick={onClick}>
      {icon}
      {label}
      {shortcut ? <Kbd>{shortcut}</Kbd> : null}
    </Button>
  );
}
