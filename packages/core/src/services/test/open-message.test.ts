import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { setPlatform, type Platform } from "../../platform.ts";
import type { Opened } from "../../providers/provider.ts";
import type { MessageDetail } from "../../types.ts";
import { openMessage } from "../open-message.ts";

const provider = {
  kind: "gmail",
  currentMessageId: vi.fn<(accountId: string, id: string) => string>((_accountId, id) => id),
  getMessage: vi.fn<(accountId: string, id: string, opened?: Opened) => Promise<MessageDetail>>(),
  errorKind: (err: unknown) =>
    err instanceof Error && err.message === "gone" ? ("notFound" as const) : null,
};
const cached = new Map<string, MessageDetail>();
const logged: unknown[] = [];

vi.mock("../../providers/index.ts", () => ({ providerFor: () => provider }));
vi.mock("../mail-store.ts", () => ({
  getMessageDetail: (_accountId: string, id: string) => cached.get(id) ?? null,
  upsertMessageDetail: (_accountId: string, detail: MessageDetail) => cached.set(detail.id, detail),
}));
vi.mock("../mail-sync.ts", () => ({ forgetMessage: vi.fn() }));

const ME = "me@gmail.test";
const detail = (id: string) => ({ id, bodyText: "Hi" }) as MessageDetail;

beforeEach(() => {
  cached.clear();
  logged.length = 0;
  provider.getMessage.mockReset();
  provider.currentMessageId.mockReset();
  provider.currentMessageId.mockImplementation((_accountId, id) => id);
  setPlatform({
    log: (_level: string, _scope: string, message: string, data: unknown) =>
      logged.push({ message, data }),
  } as unknown as Platform);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("opening a message", () => {
  it("answers everyone who asks while it's on its way with one request", async () => {
    let answer!: (detail: MessageDetail) => void;
    provider.getMessage.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const asked = [openMessage(ME, "m1"), openMessage(ME, "m1")];
    answer(detail("m1"));
    expect(await Promise.all(asked)).toEqual([detail("m1"), detail("m1")]);
    expect(provider.getMessage).toHaveBeenCalledTimes(1);

    expect(await openMessage(ME, "m1")).toEqual(detail("m1"));
    expect(provider.getMessage).toHaveBeenCalledTimes(1);
  });

  it("asks again once a failed request is over", async () => {
    provider.getMessage.mockRejectedValueOnce(new Error("offline"));
    await expect(openMessage(ME, "m2")).rejects.toThrow("offline");
    provider.getMessage.mockResolvedValueOnce(detail("m2"));
    expect(await openMessage(ME, "m2")).toEqual(detail("m2"));
  });

  it("gives up at its deadline, waiting its turn included, and logs no one's mail", async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    provider.getMessage.mockImplementation((_accountId, _id, opened) => {
      signal = opened?.signal;
      opened?.mark("queued");
      return new Promise(() => {});
    });
    const opening = openMessage(ME, "m3").catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await opening).toMatchObject({ name: "TimeoutError" });
    expect(signal?.aborted).toBe(true);
    expect(JSON.stringify(logged)).not.toMatch(/me@gmail|m3/);
    expect(logged).toEqual([
      {
        message: "opening a message: timedOut",
        data: { provider: "gmail", ms: 30_000, steps: { queued: 0 } },
      },
    ]);
  });

  it("is null once the mailbox no longer has it and aborts any sibling work", async () => {
    let signal: AbortSignal | undefined;
    provider.getMessage.mockImplementation((_accountId, _id, opened) => {
      signal = opened?.signal;
      return Promise.reject(new Error("gone"));
    });
    expect(await openMessage(ME, "m4")).toBeNull();
    expect(signal?.aborted).toBe(true);
  });

  it("resolves moved message IDs before cache lookup and in-flight deduplication", async () => {
    const preMoveId = "100:42:INBOX";
    const currentId = "200:7:Archive";
    provider.currentMessageId.mockImplementation((_accountId, id) =>
      id === preMoveId ? currentId : id,
    );

    // Offline cache hit via pre-move ID when detail is stored under current ID.
    cached.set(currentId, detail(currentId));
    expect(await openMessage(ME, preMoveId)).toEqual(detail(currentId));
    expect(provider.getMessage).not.toHaveBeenCalled();

    // In-flight deduplication across pre-move and current IDs.
    cached.clear();
    let answer!: (d: MessageDetail) => void;
    provider.getMessage.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const first = openMessage(ME, preMoveId);
    const second = openMessage(ME, currentId);
    answer(detail(currentId));
    expect(await Promise.all([first, second])).toEqual([detail(currentId), detail(currentId)]);
    expect(provider.getMessage).toHaveBeenCalledTimes(1);
    expect(provider.getMessage).toHaveBeenCalledWith(ME, currentId, expect.anything());
  });
});
