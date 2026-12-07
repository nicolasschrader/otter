import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vite-plus/test";

import { messageQuery } from "./hooks.ts";

const getMessage = vi.fn();
vi.mock("./api.ts", () => ({ mailApi: { getMessage: () => getMessage() } }));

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
  });
});
