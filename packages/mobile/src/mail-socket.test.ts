import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const nativeMock = {
  mailSocketOpen: vi.fn<(host: string, port: number, tls: boolean) => Promise<string>>(),
  mailSocketCreate: vi.fn<(host: string, port: number, tls: boolean) => string>() as
    | ReturnType<typeof vi.fn<(host: string, port: number, tls: boolean) => string>>
    | undefined,
  mailSocketConnect: vi.fn<(id: string) => Promise<void>>() as
    | ReturnType<typeof vi.fn<(id: string) => Promise<void>>>
    | undefined,
  mailSocketRead: vi.fn<(id: string) => Promise<string | null>>(),
  mailSocketWrite: vi.fn<(id: string, base64: string) => Promise<void>>(),
  mailSocketStartTls: vi.fn<(id: string) => Promise<void>>(),
  mailSocketClose: vi.fn<(id: string) => void>(),
};

vi.mock("./native.ts", () => ({ native: nativeMock }));

const { connectMailSocket } = await import("./mail-socket.ts");

beforeEach(() => {
  nativeMock.mailSocketOpen.mockReset();
  nativeMock.mailSocketCreate = vi.fn(() => "sock-1");
  nativeMock.mailSocketConnect = vi.fn(async () => {});
  nativeMock.mailSocketRead.mockReset();
  nativeMock.mailSocketWrite.mockReset();
  nativeMock.mailSocketStartTls.mockReset();
  nativeMock.mailSocketClose.mockReset();
});

describe("connectMailSocket", () => {
  it("cancels an in-flight native socket connect immediately when the signal aborts", async () => {
    nativeMock.mailSocketConnect = vi.fn(() => new Promise<void>(() => {}));
    const deadline = new AbortController();

    const opening = connectMailSocket("imap.example.test", 993, {
      tls: true,
      signal: deadline.signal,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(nativeMock.mailSocketCreate).toHaveBeenCalledWith("imap.example.test", 993, true);
    expect(nativeMock.mailSocketConnect).toHaveBeenCalledWith("sock-1");
    expect(nativeMock.mailSocketClose).not.toHaveBeenCalled();

    deadline.abort(new DOMException("The request timed out.", "TimeoutError"));
    await expect(opening).rejects.toThrow("timed out");
    expect(nativeMock.mailSocketClose).toHaveBeenCalledWith("sock-1");
  });

  it("removes its abort listener after connect succeeds so a later abort keeps the socket open", async () => {
    const deadline = new AbortController();
    const stream = await connectMailSocket("imap.example.test", 993, {
      tls: true,
      signal: deadline.signal,
    });

    deadline.abort(new DOMException("The request was cancelled.", "AbortError"));
    expect(nativeMock.mailSocketClose).not.toHaveBeenCalled();

    stream.close();
    expect(nativeMock.mailSocketClose).toHaveBeenCalledWith("sock-1");
  });

  it("falls back to mailSocketOpen on older native builds and closes the socket if it settles after abort", async () => {
    nativeMock.mailSocketCreate = undefined;
    nativeMock.mailSocketConnect = undefined;

    let finishOpen!: (id: string) => void;
    nativeMock.mailSocketOpen.mockReturnValue(
      new Promise<string>((resolve) => (finishOpen = resolve)),
    );
    const deadline = new AbortController();

    const opening = connectMailSocket("imap.example.test", 993, {
      tls: true,
      signal: deadline.signal,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    deadline.abort(new DOMException("The request timed out.", "TimeoutError"));
    await expect(opening).rejects.toThrow("timed out");
    expect(nativeMock.mailSocketClose).not.toHaveBeenCalled();

    // Once the legacy native open settles, the socket must be closed immediately so it never leaks.
    finishOpen("legacy-sock-1");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(nativeMock.mailSocketClose).toHaveBeenCalledWith("legacy-sock-1");
  });

  it("does not close a legacy mailSocketOpen socket when aborted after open succeeds", async () => {
    nativeMock.mailSocketCreate = undefined;
    nativeMock.mailSocketConnect = undefined;
    nativeMock.mailSocketOpen.mockResolvedValue("legacy-sock-2");

    const deadline = new AbortController();
    const stream = await connectMailSocket("imap.example.test", 993, {
      tls: true,
      signal: deadline.signal,
    });

    deadline.abort(new DOMException("The request was cancelled.", "AbortError"));
    expect(nativeMock.mailSocketClose).not.toHaveBeenCalled();
    stream.close();
    expect(nativeMock.mailSocketClose).toHaveBeenCalledWith("legacy-sock-2");
  });
});
