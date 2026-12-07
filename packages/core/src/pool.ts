export async function mapPool<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  results.length = items.length;
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index], index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return results;
}

/** Lets the rest of the thread run (on the phone, the interface) between stretches of work. */
export const yieldThread = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const timedOut = () => new DOMException("The request timed out.", "TimeoutError");

/**
 * A request's deadline, as `AbortSignal.timeout`, whose timer ends with `done`: otherwise it
 * stays for the whole timeout after the answer, and on the phone React Native checks every
 * pending timer at each frame. With `parent`, it also ends when that does.
 */
export function requestTimeout(
  ms: number,
  parent?: AbortSignal,
): { signal: AbortSignal; done: () => void; abort: (reason?: unknown) => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(timedOut()), ms);
  const follow = () => controller.abort(parent?.reason ?? timedOut());
  if (parent?.aborted) follow();
  else parent?.addEventListener("abort", follow);
  const done = () => {
    clearTimeout(timer);
    parent?.removeEventListener("abort", follow);
  };
  return {
    signal: controller.signal,
    done,
    abort: (reason?: unknown) => {
      done();
      if (!controller.signal.aborted) {
        controller.abort(reason ?? new DOMException("The request was cancelled.", "AbortError"));
      }
    },
  };
}

/** React Native's AbortSignal has no `throwIfAborted`. */
export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw signal.reason ?? timedOut();
}

/** Rejects once `signal` aborts, with its reason. */
export function whenAborted(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    const abort = () => reject(signal.reason ?? timedOut());
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
  });
}

/** Waits `ms`, or rejects immediately when `signal` aborts, clearing the timer and listener. */
export function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(signal.reason ?? timedOut());
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? timedOut());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
