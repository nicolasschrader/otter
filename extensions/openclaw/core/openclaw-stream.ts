import { TextStream } from "@otter/core/extension-kit";
import type { Emit } from "@otter/core/extension-kit";

export function openClawMessageText(message: unknown): string {
  const content = (message as { content?: unknown })?.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part: Record<string, unknown>) => {
      if (part?.type === "text") return String(part.text ?? "");
      if (part?.type !== "image") return "";
      const source = part.source as
        | { data?: string; media_type?: string; url?: string }
        | undefined;
      const href =
        typeof part.artifactId === "string"
          ? `otter-artifact:${encodeURIComponent(part.artifactId)}`
          : (part.url ??
            source?.url ??
            (source?.data ? `data:${source.media_type};base64,${source.data}` : undefined));
      if (typeof href !== "string") return "";
      const alt = String(part.alt ?? "Image").replace(/[[\]\\]/g, "");
      return `\n\n![${alt}](<${href}>)\n\n`;
    })
    .join("");
}

function stripCumulativePrefix(prefix: string, text: string): string | null {
  const base = prefix.trimEnd();
  if (!base || !text.startsWith(base)) return null;
  const rest = text.slice(base.length);
  if (!rest) return "";
  if (
    !/\s$/.test(prefix) &&
    !/^\s/.test(rest) &&
    /[a-zA-Z0-9]$/.test(base) &&
    /^[a-z0-9]/.test(rest)
  )
    return null;
  if (!rest.trim()) return "";
  return rest.startsWith("\n") ? rest.replace(/^\n+/, "") : rest.replace(/^\s+/, "");
}

function stripEmittedSegments(segments: string[], text: string): string {
  const nonEmpty = segments.filter(Boolean);
  if (nonEmpty.length === 0) return text;
  for (let start = 0; start < nonEmpty.length; start += 1) {
    let remaining = text;
    let matched = false;
    for (let i = start; i < nonEmpty.length; i += 1) {
      const next = stripCumulativePrefix(nonEmpty[i]!, remaining);
      if (next === null) {
        matched = false;
        break;
      }
      remaining = next;
      matched = true;
      if (!remaining) return "";
    }
    if (matched) return remaining;
  }
  return text;
}

function isEmittedPrefix(segments: string[], text: string): boolean {
  const nonEmpty = segments.filter(Boolean);
  const candidate = text.trim();
  if (!candidate || nonEmpty.length === 0) return false;
  for (let start = 0; start < nonEmpty.length; start += 1) {
    let remaining = text;
    for (let i = start; i < nonEmpty.length; i += 1) {
      const trimmed = remaining.trimStart();
      if (!trimmed) return true;
      if (nonEmpty[i]!.startsWith(trimmed)) return true;
      const next = stripCumulativePrefix(nonEmpty[i]!, remaining);
      if (next === null) break;
      remaining = next;
    }
  }
  return false;
}

export class OpenClawText {
  private stream: TextStream;
  private agentSeen = false;
  private inPreamble = false;
  private inChat = false;
  private itemId: string | undefined;
  private itemEnded = false;
  private rawText = "";
  private chatText = "";
  private said = "";
  private rawSaid = "";
  private held: string | undefined;
  private stripPrefix = "";
  private items = new Map<
    string,
    { emittedId: string; text: string; segmentIndex: number; stripPrefix: string }
  >();
  private runSegments: string[] = [];
  private currentSegmentIndex: number | undefined;

  constructor(
    private requestId: string,
    private emit: Emit,
  ) {
    this.stream = new TextStream(requestId, emit);
  }

  private newItem(id?: string): void {
    this.stream.start(id);
    this.currentSegmentIndex = undefined;
  }

  private write(text: string): void {
    this.stream.snapshot(text);
    const written = this.stream.text;
    if (written) {
      if (this.currentSegmentIndex === undefined) {
        this.currentSegmentIndex = this.runSegments.length;
        this.runSegments.push(written);
      } else {
        this.runSegments[this.currentSegmentIndex] = written;
      }
      if (this.itemId)
        this.items.set(this.itemId, {
          emittedId: this.stream.currentId,
          text: written,
          segmentIndex: this.currentSegmentIndex,
          stripPrefix: this.stripPrefix,
        });
    } else if (this.currentSegmentIndex !== undefined) {
      this.runSegments[this.currentSegmentIndex] = "";
      if (this.itemId)
        this.items.set(this.itemId, {
          emittedId: this.stream.currentId,
          text: "",
          segmentIndex: this.currentSegmentIndex,
          stripPrefix: this.stripPrefix,
        });
    }
  }

  private switchItem(id?: string, hold = true): void {
    this.said = this.stream.text || this.said;
    this.rawSaid = this.rawText || this.rawSaid;
    this.newItem(id);
    this.itemId = id;
    this.itemEnded = false;
    this.inChat = false;
    this.rawText = "";
    this.stripPrefix = "";
    this.held = hold && (this.said || this.rawSaid) ? "" : undefined;
  }

  private updatePriorItem(id: string, text: string, ended = false, strip = true): void {
    const entry = this.items.get(id);
    if (!entry) return;
    if (!text) {
      if (ended && entry.text !== "") {
        this.emit({ requestId: this.requestId, type: "text", id: entry.emittedId, text: "" });
        entry.text = "";
        this.runSegments[entry.segmentIndex] = "";
      }
      return;
    }
    const candidate =
      strip && entry.stripPrefix ? (stripCumulativePrefix(entry.stripPrefix, text) ?? text) : text;
    if (ended) {
      if (candidate !== entry.text) {
        this.emit({
          requestId: this.requestId,
          type: "text",
          id: entry.emittedId,
          text: candidate,
        });
        entry.text = candidate;
        this.runSegments[entry.segmentIndex] = candidate;
      }
      return;
    }
    if (!candidate || entry.text.startsWith(candidate)) return;
    if (candidate.startsWith(entry.text)) {
      this.emit({ requestId: this.requestId, type: "text", id: entry.emittedId, text: candidate });
      entry.text = candidate;
      this.runSegments[entry.segmentIndex] = candidate;
    }
  }

  boundary(): void {
    this.newItem();
    this.itemId = undefined;
    this.itemEnded = false;
    this.inPreamble = false;
    this.inChat = false;
    this.rawText = "";
    this.said = "";
    this.rawSaid = "";
    this.held = undefined;
    this.stripPrefix = "";
  }

  /**
   * Commentary between tool calls: the gateway sends it as `item` events
   * (kind "preamble") with the whole text so far, each in a text item of its own.
   */
  preamble(itemId: string | undefined, text: string, ended: boolean): void {
    if (itemId && itemId !== this.itemId && this.items.has(itemId)) {
      this.updatePriorItem(itemId, text, ended);
      return;
    }
    const adoptChat =
      this.inChat &&
      this.stream.text &&
      (text.startsWith(this.stream.text) || this.stream.text.startsWith(text));
    if (adoptChat) {
      this.inChat = false;
      this.itemId = itemId;
      this.rawText = this.stream.text;
      if (itemId && this.currentSegmentIndex !== undefined)
        this.items.set(itemId, {
          emittedId: this.stream.currentId,
          text: this.stream.text,
          segmentIndex: this.currentSegmentIndex,
          stripPrefix: this.stripPrefix,
        });
    } else if (itemId ? itemId !== this.itemId : !this.inPreamble || this.itemEnded) {
      this.switchItem(itemId, false);
    }
    this.inPreamble = !ended;
    if (
      ended
        ? text !== this.stream.text
        : text && !this.stream.text.startsWith(text) && !this.rawText.startsWith(text)
    ) {
      this.rawText = text;
      this.show(text, ended);
    }
    if (ended) {
      this.itemEnded = true;
      this.inPreamble = false;
    }
  }

  replay(): void {
    if (!this.itemEnded) this.stream.replay();
  }

  /** A run that continues the turn (after a yield) writes text of its own, after what's there. */
  nextRun(): void {
    this.boundary();
    this.agentSeen = false;
    this.chatText = "";
    this.items.clear();
    this.runSegments = [];
  }

  assistant(data: Record<string, unknown>): void {
    const text = typeof data.text === "string" ? data.text : undefined;
    const delta = typeof data.delta === "string" ? data.delta : "";
    if (text === undefined && !delta) return;
    this.agentSeen = true;
    const id = typeof data.itemId === "string" ? data.itemId : undefined;
    if (id && id !== this.itemId && this.items.has(id)) {
      if (text !== undefined) {
        this.updatePriorItem(id, text, Boolean(data.replace), true);
      } else if (delta) {
        const entry = this.items.get(id)!;
        this.updatePriorItem(
          id,
          data.replace ? delta : entry.text + delta,
          Boolean(data.replace),
          Boolean(data.replace),
        );
      }
      return;
    }
    const chatPrior =
      this.inChat && this.currentSegmentIndex !== undefined
        ? this.runSegments.slice(0, this.currentSegmentIndex)
        : [];
    const directChatMatch =
      this.inChat &&
      Boolean(this.stream.text) &&
      Boolean(text) &&
      (text!.startsWith(this.stream.text) || this.stream.text.startsWith(text!));
    const strippedChatCandidate =
      this.inChat && this.stream.text && text !== undefined && chatPrior.length > 0
        ? stripEmittedSegments(chatPrior, text)
        : undefined;
    const strippedChatMatch =
      Boolean(strippedChatCandidate) &&
      (strippedChatCandidate!.startsWith(this.stream.text) ||
        this.stream.text.startsWith(strippedChatCandidate!));
    const adoptChat =
      this.inChat &&
      this.stream.text &&
      (text !== undefined ? directChatMatch || strippedChatMatch : !data.replace);
    if (adoptChat) {
      this.inChat = false;
      this.itemId = id;
      if (
        strippedChatMatch &&
        text !== undefined &&
        strippedChatCandidate !== undefined &&
        strippedChatCandidate !== text
      ) {
        const prefixLen = text.length - strippedChatCandidate.length;
        const exactPrefix = text.slice(0, prefixLen).trimEnd();
        if (exactPrefix && stripCumulativePrefix(exactPrefix, text) === strippedChatCandidate) {
          this.stripPrefix = exactPrefix;
        }
      }
      this.rawText = this.stream.text;
      if (id && this.currentSegmentIndex !== undefined)
        this.items.set(id, {
          emittedId: this.stream.currentId,
          text: this.stream.text,
          segmentIndex: this.currentSegmentIndex,
          stripPrefix: this.stripPrefix,
        });
    } else if (id ? id !== this.itemId : this.itemEnded) {
      this.switchItem(id, true);
    } else if (id) {
      this.itemId = id;
    }
    const raw = text ?? (data.replace ? delta : this.rawText + delta);
    const effective =
      this.stripPrefix && raw ? (stripCumulativePrefix(this.stripPrefix, raw) ?? raw) : raw;
    if (
      !data.replace &&
      text !== undefined &&
      this.stream.text &&
      (this.stream.text.startsWith(effective) || this.rawText.startsWith(raw))
    )
      return;
    this.rawText = raw;
    this.show(raw, Boolean(data.replace));
  }

  private show(raw: string, replace = false): void {
    if (this.stripPrefix) {
      const stripped = stripCumulativePrefix(this.stripPrefix, raw);
      if (stripped !== null) {
        if (stripped || replace) this.write(stripped);
        return;
      }
      this.stripPrefix = "";
    }
    if (this.held !== undefined) {
      if (this.rawSaid.startsWith(raw) || this.said.startsWith(raw)) {
        this.held = raw;
        return;
      }
      for (const prefix of [this.rawSaid, this.said]) {
        const stripped = stripCumulativePrefix(prefix, raw);
        if (stripped !== null) {
          this.stripPrefix = prefix;
          this.held = undefined;
          if (stripped || replace) this.write(stripped);
          return;
        }
      }
      this.held = undefined;
    }
    this.write(raw);
  }

  chat(payload: Record<string, unknown>, final = false): void {
    const next = payload.message
      ? openClawMessageText(payload.message)
      : `${payload.replace ? "" : this.chatText}${String(payload.deltaText ?? "")}`;
    if (!this.agentSeen && !this.inPreamble) {
      const prior =
        this.inChat && this.currentSegmentIndex !== undefined
          ? this.runSegments.slice(0, this.currentSegmentIndex)
          : this.runSegments;
      const shown = stripEmittedSegments(prior, next);
      if (isEmittedPrefix(prior, next)) {
        if (this.inChat && this.stream.text) this.write("");
      } else if (shown) {
        if (!this.inChat && (this.itemEnded || this.itemId !== undefined || this.stream.text)) {
          this.newItem();
          this.itemId = undefined;
          this.itemEnded = false;
        }
        this.inChat = true;
        this.write(shown);
      } else if (this.inChat) {
        this.write("");
      }
      this.chatText = next;
    } else if (final && (!this.stream.text || this.itemEnded || this.inPreamble)) {
      const shown = stripEmittedSegments(this.runSegments, next);
      if (shown) {
        if (this.itemEnded || this.inPreamble) {
          this.newItem();
          this.itemId = undefined;
          this.itemEnded = false;
          this.inPreamble = false;
        }
        this.inChat = true;
        this.write(shown);
      }
    } else if (final) {
      const prior =
        this.currentSegmentIndex !== undefined
          ? this.runSegments.slice(0, this.currentSegmentIndex)
          : this.runSegments;
      const content = (payload.message as { content?: unknown })?.content;
      const priorImageMarkdown = Array.isArray(content)
        ? content
            .filter((p) => p?.type === "image")
            .map((p) => openClawMessageText({ content: [p] }))
            .filter((img) => {
              const trimmed = img.trim();
              return (
                Boolean(trimmed) &&
                !this.stream.text.includes(trimmed) &&
                prior.some((seg) => seg.includes(trimmed))
              );
            })
        : [];
      const stripPriorImages = (value: string): string => {
        if (priorImageMarkdown.length === 0) return value;
        let out = value;
        for (const img of priorImageMarkdown) {
          out = out.replace(img, "").replace(img.trim(), "");
        }
        return out.trimEnd();
      };
      const reconciled = stripPriorImages(stripEmittedSegments(prior, next));
      const cleanedNext = stripPriorImages(next);
      const extended = reconciled.startsWith(this.stream.text)
        ? reconciled
        : cleanedNext.startsWith(this.stream.text)
          ? cleanedNext
          : "";
      if (extended.length > this.stream.text.length) {
        this.write(extended);
      }
      if (Array.isArray(content)) {
        const missingImages = content
          .filter((p) => p?.type === "image")
          .map((p) => openClawMessageText({ content: [p] }))
          .filter((img) => {
            const trimmed = img.trim();
            return (
              Boolean(trimmed) &&
              !this.stream.text.includes(trimmed) &&
              !this.runSegments.some((seg) => seg.includes(trimmed))
            );
          })
          .join("");
        if (missingImages) {
          this.stream.append(missingImages);
          if (this.currentSegmentIndex !== undefined)
            this.runSegments[this.currentSegmentIndex] = this.stream.text;
          if (this.itemId) {
            const entry = this.items.get(this.itemId);
            if (entry) entry.text = this.stream.text;
          }
        }
      }
    } else {
      this.chatText = next;
    }
  }
}
