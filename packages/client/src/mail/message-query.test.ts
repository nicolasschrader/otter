import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { messageQuery, prefetchMessage, queryKeys } from "./hooks.ts";
import type { MessageDetail } from "./types.ts";

const getMessage = vi.fn();
vi.mock("./api.ts", () => ({
  mailApi: {
    getMessage: (accountId: string, messageId: string, options?: { prefetch?: boolean }) =>
      getMessage(accountId, messageId, options),
  },
}));

beforeEach(() => {
  getMessage.mockReset();
});

describe("A message's body", () => {
  it("fails once, for the reader to offer Retry, instead of trying again behind a spinner", async () => {
    getMessage.mockRejectedValue(new Error("The request timed out."));
    const client = new QueryClient({ defaultOptions: { queries: { retry: 2, retryDelay: 0 } } });
    const observer = new QueryObserver(client, messageQuery("me@gmail.test", "m1"));
    const failed = new Promise((resolve) =>
      observer.subscribe((result) => result.isError && resolve(result.error)),
    );
    expect(await failed).toMatchObject({ message: "The request timed out." });
    expect(getMessage).toHaveBeenCalledTimes(1);
    expect(getMessage).toHaveBeenCalledWith("me@gmail.test", "m1", undefined);
  });

  it("prefetches with prefetch: true and lets an explicit open start immediately while prefetch is in flight", async () => {
    let finishPrefetch!: (detail: MessageDetail) => void;
    let finishOpen!: (detail: MessageDetail) => void;
    getMessage
      .mockImplementationOnce(
        () => new Promise<MessageDetail>((resolve) => (finishPrefetch = resolve)),
      )
      .mockImplementationOnce(
        () => new Promise<MessageDetail>((resolve) => (finishOpen = resolve)),
      );

    const client = new QueryClient();
    const prefetched = prefetchMessage(client, "me@gmail.test", "m2");
    expect(getMessage).toHaveBeenNthCalledWith(1, "me@gmail.test", "m2", { prefetch: true });

    // Opening the same message before prefetch completes must still call getMessage without prefetch.
    const observer = new QueryObserver(client, messageQuery("me@gmail.test", "m2"));
    const loaded = new Promise<MessageDetail | null>((resolve) =>
      observer.subscribe((result) => {
        if (result.isSuccess) resolve(result.data);
      }),
    );
    expect(getMessage).toHaveBeenCalledTimes(2);
    expect(getMessage).toHaveBeenNthCalledWith(2, "me@gmail.test", "m2", undefined);

    const openedDetail = { id: "m2", bodyText: "opened" } as MessageDetail;
    finishOpen(openedDetail);
    expect(await loaded).toEqual(openedDetail);

    // Late prefetch completion must not overwrite the explicit open's data.
    finishPrefetch({ id: "m2", bodyText: "stale prefetch" } as MessageDetail);
    await prefetched;
    expect(client.getQueryData(queryKeys.message("me@gmail.test", "m2"))).toEqual(openedDetail);
  });
});
