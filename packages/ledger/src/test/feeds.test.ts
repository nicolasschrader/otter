import { describe, expect, it } from "vite-plus/test";
import {
  entryQuerySchema,
  type Actor,
  type ConnectBankResponse,
  type Feed,
  type ImportLine,
  type PendingLine,
} from "@otter/contracts/accounting";

import {
  ConsentExpired,
  handleFeedRequest,
  syncFeeds,
  type BankHost,
  type BankProvider,
} from "../feeds.ts";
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
    refuses: false,
  };
  const provider: BankProvider = {
    banks: async () => {
      if (bank.refuses) throw new Error("Unknown application.");
      return [{ name: "N26", country: "DE", logo: null }];
    },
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
  const host: BankHost = {
    redirectUrl: "https://accounting.example/api/feeds/callback",
    seal: async (key) => `sealed(${key.length})`,
    provider: async () => provider,
  };
  return { bank, provider, host };
}

const KEY = `-----BEGIN PRIVATE KEY-----\n${"k".repeat(300)}\n-----END PRIVATE KEY-----`;

function setup(redirects = false, application = true) {
  let n = 0;
  let now = START;
  const ledger = openLedger(memorySql(), { id: () => `id-${++n}`, now: () => now });
  const scripted = scriptedBank(redirects);
  if (application) ledger.setBankApplication({ appId: "app-robin", sealedKey: "sealed" });
  const call = async <T>(
    method: string,
    path: string[],
    body?: unknown,
    role: "owner" | "editor" = "owner",
  ) => {
    const answer = await handleFeedRequest(ledger, scripted.host, {
      method,
      path,
      query: new URLSearchParams(),
      body,
      actor: robin,
      role,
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

describe("the workspace's own application", () => {
  it("is asked for before any bank can be connected", async () => {
    const { call, ledger, host, time } = setup(false, false);
    expect((await call("GET", ["bank"])).body.data).toEqual({
      appId: null,
      redirectUrl: "https://accounting.example/api/feeds/callback",
    });
    for (const [method, path] of [
      ["GET", ["banks"]],
      ["POST", ["feeds"]],
    ] as const) {
      const refused = await call(method, [...path], { bank: { name: "N26", country: "DE" } });
      expect(refused).toMatchObject({
        status: 409,
        body: { error: { message: "Add your Enable Banking application first." } },
      });
    }
    // The schedule has nothing to sync, and says nothing.
    await syncFeeds(ledger, host, robin, time());
  });

  it("is kept once Enable Banking accepts it, its key sealed and never given back", async () => {
    const { bank, call, ledger } = setup(false, false);
    bank.refuses = true;
    const refused = await call("PUT", ["bank"], { appId: "app-robin-1", privateKey: KEY });
    expect(refused).toMatchObject({
      status: 400,
      body: {
        error: { message: "Enable Banking didn't accept that application. Unknown application." },
      },
    });
    expect(ledger.bankApplication()).toBeNull();

    bank.refuses = false;
    const kept = await call("PUT", ["bank"], { appId: "app-robin-1", privateKey: KEY });
    expect(kept.body.data).toMatchObject({ appId: "app-robin-1" });
    expect(JSON.stringify(kept.body)).not.toContain("kkkk");
    expect(ledger.bankApplication()).toEqual({
      appId: "app-robin-1",
      sealedKey: `sealed(${KEY.length})`,
    });
    expect((await call("GET", ["banks"])).status).toBe(200);
  });

  it("is the owner's to set, and taking it away ends every connection made with it", async () => {
    const { bank, call, ledger, entries } = setup();
    expect(
      (await call("PUT", ["bank"], { appId: "app-other", privateKey: KEY }, "editor")).status,
    ).toBe(403);
    bank.booked = [
      { bookedOn: "2026-05-30", amountMinor: -42_10, description: "DELHAIZE", externalId: "r" },
    ];
    await call("POST", ["feeds"], { bank: { name: "N26", country: "DE" } });
    expect(ledger.feeds()).toHaveLength(1);
    expect((await call("DELETE", ["bank"])).body.data).toMatchObject({ appId: null });
    expect(bank.ended).toEqual(["session-1"]);
    expect(ledger.feeds()).toEqual([]);
    expect(entries()).toHaveLength(1);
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
    const { bank, ledger, host, entries, later, time } = await connected();
    later(6 * 60 * 60_000);
    bank.booked.push(line("2026-06-01", -3_50, "Coffee", "ref-3"));
    await syncFeeds(ledger, host, robin, time());
    await syncFeeds(ledger, host, robin, time());
    expect(bank.asked.slice(1)).toEqual([
      { from: "2026-05-25", first: false },
      { from: "2026-05-25", first: false },
    ]);
    expect(entries().map((e) => e.description)).toEqual(["Coffee", "DELHAIZE"]);
    expect(ledger.feeds()[0]).toMatchObject({ status: "connected", historyFrom: "2026-05-30" });
  });

  it("says why it failed, and that consent ran out when it did", async () => {
    const { bank, call, ledger, host, time } = await connected();
    bank.failure = new Error("The bank didn't answer.");
    const failed = await call<Feed[]>("POST", ["feeds", "sync"], {});
    expect(failed.body.data[0]).toMatchObject({
      status: "failed",
      error: "The bank didn't answer.",
    });
    bank.failure = new ConsentExpired("N26 asks you to connect again.");
    await syncFeeds(ledger, host, robin, time());
    expect(ledger.feeds()[0]).toMatchObject({ status: "expired" });
    // An expired consent isn't tried again until it's given again.
    const asked = bank.asked.length;
    await syncFeeds(ledger, host, robin, time());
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
    const { ledger, host } = setup();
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
    expect((await handleFeedRequest(ledger, host, request))?.status).toBe(403);
    expect(await handleFeedRequest(ledger, host, { ...request, path: ["entries"] })).toBeNull();
  });
});
