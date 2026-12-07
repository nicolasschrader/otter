import { describe, expect, it } from "vite-plus/test";
import {
  entryQuerySchema,
  type Actor,
  type ConnectBankResponse,
  type Feed,
  type ImportLine,
  type PendingLine,
} from "@otter/contracts/accounting";

import { ConsentExpired, handleFeedRequest, syncFeeds, type BankProvider } from "../feeds.ts";
import { openLedger } from "../ledger.ts";
import { memorySql } from "./sqlite.ts";

const robin: Actor = { id: "robin", name: "Robin" };
const DAY = 86_400_000;
const START = Date.UTC(2026, 5, 1);

/** A bank that answers from what the test puts in it. */
function scriptedBank(redirects = false) {
  const bank = {
    booked: [] as ImportLine[],
    pending: [] as PendingLine[],
    asked: [] as { from: string; first: boolean }[],
    ended: [] as string[],
    failure: null as Error | null,
    consents: 0,
  };
  const provider: BankProvider = {
    banks: async () => [{ name: "N26", country: "DE", logo: null }],
    startConsent: async ({ state }) =>
      redirects ? { url: `https://bank.example/consent?state=${state}` } : { code: "code-1" },
    finishConsent: async () => ({
      session: `session-${++bank.consents}`,
      validUntil: START + 90 * DAY,
      accounts: [
        {
          uid: `uid-${bank.consents}`,
          hash: "hash-main",
          iban: "DE89 3704 0044 0532 0130 00",
          name: "Main account",
          currency: "EUR",
          kind: "bank",
        },
      ],
    }),
    lines: async ({ from, first }) => {
      bank.asked.push({ from, first });
      if (bank.failure) throw bank.failure;
      return { booked: bank.booked.filter((l) => l.bookedOn >= from), pending: bank.pending };
    },
    endConsent: async (session) => void bank.ended.push(session),
  };
  return { bank, provider };
}

function setup(redirects = false) {
  let n = 0;
  let now = START;
  const ledger = openLedger(memorySql(), { id: () => `id-${++n}`, now: () => now });
  const scripted = scriptedBank(redirects);
  const call = async <T>(method: string, path: string[], body?: unknown) => {
    const answer = await handleFeedRequest(ledger, scripted.provider, {
      method,
      path,
      query: new URLSearchParams(),
      body,
      actor: robin,
      role: "owner",
      workspace: { name: "Personal", kind: "personal", currency: "EUR" },
      state: "state-1",
      now,
    });
    return answer as { status: number; body: { data: T; error?: { message: string } } };
  };
  const entries = () => ledger.entries(entryQuerySchema.parse({})).data;
  return {
    ledger,
    ...scripted,
    call,
    entries,
    later: (ms: number) => (now += ms),
    time: () => now,
  };
}

const line = (bookedOn: string, amountMinor: number, description: string, externalId: string) => ({
  bookedOn,
  amountMinor,
  description,
  externalId,
});

describe("connecting a bank", () => {
  it("makes the account, brings its history and says how the sync went", async () => {
    const { bank, call, ledger, entries } = setup();
    bank.booked = [
      line("2026-05-28", 3200_00, "Salary", "ref-1"),
      line("2026-05-30", -42_10, "DELHAIZE", "ref-2"),
    ];
    bank.pending = [
      { bookedOn: null, amountMinor: -9_90, currency: "EUR", description: "Card hold" },
    ];
    const done = await call<ConnectBankResponse>("POST", ["feeds"], {
      bank: { name: "N26", country: "DE" },
    });
    expect(done.status).toBe(201);
    expect(done.body.data.url).toBeNull();
    expect(done.body.data.feeds).toMatchObject([
      {
        bank: { name: "N26", country: "DE" },
        status: "connected",
        error: null,
        historyFrom: "2026-05-28",
        pending: [{ description: "Card hold" }],
      },
    ]);
    expect(bank.asked).toEqual([{ from: "2025-06-01", first: true }]);
    expect(ledger.accounts()).toMatchObject([
      { name: "Main account", institution: "N26", balanceMinor: 3157_90, entryCount: 2 },
    ]);
    expect(entries().map((e) => e.description)).toEqual(["DELHAIZE", "Salary"]);
    expect(ledger.history(1)[0]!.summary).toBe("Imported 2 entries from N26");
    // What the provider calls the consent never leaves the ledger.
    expect(JSON.stringify(done.body)).not.toContain("session-1");
  });

  it("feeds the account that has the bank account's IBAN", async () => {
    const { call, ledger } = setup();
    const mine = ledger.createAccount(robin, {
      name: "Everyday",
      kind: "bank",
      currency: "EUR",
      institution: null,
      number: "DE89370400440532013000",
      openingMinor: 0,
    }).data;
    const done = await call<ConnectBankResponse>("POST", ["feeds"], {
      bank: { name: "N26", country: "DE" },
    });
    expect(done.body.data.feeds[0]!.accountId).toBe(mine.id);
    expect(ledger.accounts()).toHaveLength(1);
  });

  it("answers where to give consent when the bank must be visited, and completes it after", async () => {
    const { call, bank, ledger } = setup(true);
    const started = await call<ConnectBankResponse>("POST", ["feeds"], {
      bank: { name: "N26", country: "DE" },
    });
    expect(started.body.data).toEqual({
      url: "https://bank.example/consent?state=state-1",
      feeds: [],
    });
    expect(ledger.feeds()).toEqual([]);
    bank.booked = [line("2026-05-30", -42_10, "DELHAIZE", "ref-2")];
    const done = await call<Feed[]>("POST", ["feeds", "complete"], {
      code: "from-the-bank",
      bank: { name: "N26", country: "DE" },
    });
    expect(done.body.data).toMatchObject([{ status: "connected" }]);
  });
});

describe("syncing", () => {
  async function connected() {
    const made = setup();
    made.bank.booked = [line("2026-05-30", -42_10, "DELHAIZE", "ref-2")];
    await made.call("POST", ["feeds"], { bank: { name: "N26", country: "DE" } });
    return made;
  }

  it("asks again for the last days and adds only what is new", async () => {
    const { bank, ledger, provider, entries, later, time } = await connected();
    later(6 * 60 * 60_000);
    bank.booked.push(line("2026-06-01", -3_50, "Coffee", "ref-3"));
    await syncFeeds(ledger, provider, robin, time());
    await syncFeeds(ledger, provider, robin, time());
    expect(bank.asked.slice(1)).toEqual([
      { from: "2026-05-25", first: false },
      { from: "2026-05-25", first: false },
    ]);
    expect(entries().map((e) => e.description)).toEqual(["Coffee", "DELHAIZE"]);
    expect(ledger.feeds()[0]).toMatchObject({ status: "connected", historyFrom: "2026-05-30" });
  });

  it("says why it failed, and that consent ran out when it did", async () => {
    const { bank, call, ledger, provider, time } = await connected();
    bank.failure = new Error("The bank didn't answer.");
    const failed = await call<Feed[]>("POST", ["feeds", "sync"], {});
    expect(failed.body.data[0]).toMatchObject({
      status: "failed",
      error: "The bank didn't answer.",
    });
    bank.failure = new ConsentExpired("N26 asks you to connect again.");
    await syncFeeds(ledger, provider, robin, time());
    expect(ledger.feeds()[0]).toMatchObject({ status: "expired" });
    // An expired consent isn't tried again until it's given again.
    const asked = bank.asked.length;
    await syncFeeds(ledger, provider, robin, time());
    expect(bank.asked).toHaveLength(asked);

    bank.failure = null;
    await call("POST", ["feeds"], { bank: { name: "N26", country: "DE" } });
    expect(ledger.feeds()).toMatchObject([{ status: "connected", error: null }]);
    expect(ledger.accounts()).toHaveLength(1);
  });

  it("disconnects: the bank's consent is ended and the lines stay", async () => {
    const { bank, call, ledger, entries } = await connected();
    const [feed] = ledger.feeds();
    const done = await call<Feed[]>("DELETE", ["feeds", feed!.id]);
    expect(done.body.data).toEqual([]);
    expect(bank.ended).toEqual(["session-1"]);
    expect(entries()).toHaveLength(1);
  });

  it("is refused to a viewer, and is no route of anything else", async () => {
    const { ledger, provider } = setup();
    const request = {
      method: "POST",
      path: ["feeds", "sync"],
      query: new URLSearchParams(),
      body: {},
      actor: robin,
      role: "viewer" as const,
      workspace: { name: "Personal", kind: "personal" as const, currency: "EUR" },
      state: "s",
      now: START,
    };
    expect((await handleFeedRequest(ledger, provider, request))?.status).toBe(403);
    expect(await handleFeedRequest(ledger, provider, { ...request, path: ["entries"] })).toBeNull();
  });
});
