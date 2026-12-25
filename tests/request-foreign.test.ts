import "./helpers/sender-sendgrid";
import { randomUUID } from "node:crypto";
import { connect, createServer, type AddressInfo } from "node:net";
import { Client } from "pg";
import { describe, expect, it, vi } from "vitest";
import { deriveDataRequestToken, hashDataRequestToken } from "@/server/data-request-token";
import { linkOf } from "./helpers/request-link";
import { onlySuspicion, tellsApart, usual, type Timed } from "./helpers/same-time";
import { TOKEN_SECRET as SECRET, addressOf, changed, json, linkToken, mailedLink, raceDatabase } from "./helpers/request-races";

/**
 * YL-071: somebody else's request. Every refusal goes through the real routes and leaves every table, log line and
 * mail as it was. Already covered elsewhere and not repeated: 401 for every record without a permission and the wrong
 * product in every direction (data-request-lifecycle), a new and a duplicate address (data-request-route).
 */
vi.setConfig({ testTimeout: 90_000, hookTimeout: 180_000 });
const { instance, request, state, sql } = raceDatabase("t_fo");

/** Stored rows without their version, to say exactly which columns moved. */
const rows = (list: string[]) => list.map((text) => {
  const row = JSON.parse(text) as Record<string, unknown>;
  delete row.version;
  return row;
});

/** Runs `work` and returns the statements it sent to the database, in order. */
async function statements(work: () => Promise<unknown>): Promise<string[]> {
  const spy = vi.spyOn(Client.prototype, "query");
  try {
    await work();
    return spy.mock.calls.map(([text]) => String(text));
  } finally {
    spy.mockRestore();
  }
}

describe("a link that is not valid", () => {
  it("wrong, foreign, used, expired, never mailed or cut: one answer, nothing changes, and for every link of ours the same single statement", async () => {
    const server = await instance();
    const mine = await request("sent", { product: "lifeos" });
    const late = await request("sent", { product: "motion" });
    const queued = await request("queued");
    const used = await request("sent");
    await sql("UPDATE data_requests SET verification_expires_at = now() - interval '1 second' WHERE id = $1", [late]);
    expect(json(await server.post({ token: mailedLink(used) }))).toEqual({ verified: true });

    const other = "another-secret-with-at-least-32-bytes!";
    const ours = {
      "a request that does not exist": mailedLink(randomUUID()), "the stored hash": linkOf(hashDataRequestToken(linkToken(mine)), SECRET),
      "a real request, its token made with another key": linkOf(deriveDataRequestToken(mine, addressOf(mine), other), SECRET),
      closed: mailedLink(await request("completed")), "run out before": mailedLink(await request("expired")),
      used: mailedLink(used), expired: mailedLink(late), "never mailed": mailedLink(queued),
    };
    const link = mailedLink(mine);
    const notOurs = {
      cut: link.slice(0, -1), longer: `${link}0`, "upper case": link.toUpperCase(), "the request id": mine, empty: "", "without the seal": linkToken(mine),
      "made up": "f".repeat(104), "sealed with another key": linkOf(linkToken(mine), other), "the seal of another link": linkToken(mine) + mailedLink(late).slice(64),
      "a later end": `${link.slice(0, 64)}ffffffff${link.slice(72)}`, "past its end": linkOf(linkToken(mine), SECRET, new Date(Date.now() - 26 * 3_600_000)),
    };
    const before = await state();
    const answers = new Map<string, string>();
    const work = new Map<string, string[]>();
    for (const [name, token] of Object.entries({ ...ours, ...notOurs })) {
      work.set(name, await statements(async () => { answers.set(name, JSON.stringify(await server.post({ token }))); }));
      expect(changed(before, await state()), name).toEqual([]);
    }
    expect(new Set(answers.values()).size, JSON.stringify([...answers])).toBe(1);
    expect(JSON.parse(answers.get("closed")!)).toMatchObject({ status: 200, text: '{"verified":false}' });
    // No extra step that would show in the time: one and the same statement whether a request exists, was used or ran out.
    for (const name of Object.keys(ours)) expect([name, work.get(name)]).toEqual([name, work.get("closed")]);
    expect(work.get("closed")).toHaveLength(1);
    // What is not a link of ours is refused before the database; that says nothing about any request.
    for (const name of Object.keys(notOurs)) expect([name, work.get(name)]).toEqual([name, []]);
    expect(json(await server.post({ token: mailedLink(mine) }))).toEqual({ verified: true }); // after all that it is still the owner's
  });

  it("the link of product A opens A only, whatever else the message names; B, its neighbour and the counters stay", async () => {
    const server = await instance();
    const email = "one@example.test";
    const a = await request("sent", { product: "lifeos", email });
    const b = await request("sent", { product: "motion", email });
    const before = await state();
    expect(json(await server.post({ token: mailedLink(a), product: "motion", email: "two@example.test", requestType: "access" }))).toEqual({ verified: true });
    const after = await state();
    expect(changed(before, after)).toEqual(["data_requests", "event_outbox"]);
    const old = rows(before.data_requests).find((row) => row.id === a);
    expect(rows(after.data_requests.filter((row) => !before.data_requests.includes(row)))).toEqual([{ ...old, verification_state: "verified", verification_token_hash: null }]);
    expect(after.data_requests.find((row) => row.includes(b))).toBe(before.data_requests.find((row) => row.includes(b)));
    expect(after.event_outbox).toEqual(expect.arrayContaining(before.event_outbox)); // both mail jobs, untouched
    expect(rows(after.event_outbox.filter((row) => !before.event_outbox.includes(row))))
      .toEqual([expect.objectContaining({ event_type: "data_request_staff_notice", aggregate_id: a, payload_json: { product: "lifeos" } })]);
  });
});

describe("a staff completion for the wrong request", () => {
  it("unknown, waiting, run out, already closed or of another product: one answer, nothing changes", async () => {
    const server = await instance();
    const verified = await request("verified", { product: "lifeos" });
    const targets: Array<[string, string | null]> = [
      [randomUUID(), null], [await request("queued"), null], [await request("sent"), null], [await request("expired"), null],
      [await request("completed"), null], [verified, "motion"], [verified, null],
    ];
    const before = await state();
    const answers = new Set<string>();
    for (const [id, product] of targets) {
      answers.add(JSON.stringify(await server.complete(id, product)));
      expect(changed(before, await state())).toEqual([]);
    }
    expect([...answers].map((answer) => JSON.parse(answer))).toMatchObject([{ status: 200, text: '{"completed":false}' }]);
    // Without the permission even the right request looks like the others.
    const refused = [await server.complete(verified, "lifeos", "wrong"), await server.complete(randomUUID(), null, "wrong")];
    expect(refused[0]).toEqual(refused[1]);
    expect(refused[0]).toMatchObject({ status: 401, text: '{"error":"unauthorized"}' });
    expect(changed(before, await state())).toEqual([]);
    expect(json(await server.complete(verified, "lifeos"))).toEqual({ completed: true });
  });
});

describe("the form, sent by a stranger for an address", () => {
  it("answers the same whether the address is new, waiting, verified, closed or run out", async () => {
    const server = await instance();
    const answers = new Set<string>();
    for (const kind of [null, "queued", "sent", "verified", "completed", "expired"] as const) {
      const email = `${kind}@example.test`;
      if (kind) await request(kind, { email });
      await sql("TRUNCATE request_gate_buckets"); // otherwise the fifth form of the day is refused
      const before = await state();
      answers.add(JSON.stringify(await server.post({ email, requestType: "delete", locale: "en" })));
      const stored = kind === null || kind === "completed" || kind === "expired";
      // A duplicate changes the counters of the sender's network (hour and day) and takes the place of a mail, and nothing else.
      const after = await state();
      expect([kind, changed(before, after)]).toEqual([kind, [
        ...(stored ? ["data_requests"] : []), "event_outbox", "request_gate_buckets", ...(kind === null ? ["request_gate_salts"] : []), // the salt of the day, once
      ]]);
      for (const table of ["data_requests", "event_outbox"]) {
        expect(after[table]).toEqual(expect.arrayContaining(before[table]));
        expect(after[table]).toHaveLength(before[table].length + (stored || table === "event_outbox" ? 1 : 0));
      }
      // That place carries nothing of the form: no language, no key, and the number of no request.
      const [place] = rows(after.event_outbox.filter((row) => !before.event_outbox.includes(row)));
      expect(place.payload_json).toEqual(stored ? { locale: "en", tokenKeyId: "k1" } : { repeated: true });
      expect(await sql("SELECT 1 FROM data_requests WHERE id = $1", [place.aggregate_id])).toHaveLength(stored ? 1 : 0);
      expect(await sql("SELECT scope, hits FROM request_gate_buckets ORDER BY scope")).toEqual([{ scope: "dsr_ip_day", hits: 1 }, { scope: "dsr_ip_hour", hits: 1 }]);
    }
    expect([...answers].map((answer) => JSON.parse(answer))).toMatchObject([{ status: 202, text: '{"status":"submitted"}' }]);
  });

  /** What one form asked: every statement with the number of its values, and how many rows the one that stores has written. */
  async function form(server: Awaited<ReturnType<typeof instance>>, email: string, loseCommit = false) {
    const query = Client.prototype.query as (...args: unknown[]) => Promise<{ rowCount: number }>;
    const asked: string[] = [];
    const written: Promise<number>[] = [];
    const spy = vi.spyOn(Client.prototype, "query").mockImplementation(function (this: Client, ...args: unknown[]) {
      const [text, values] = args as [string, unknown[] | undefined];
      asked.push(values ? `${text} -- ${values.length} values` : text);
      const answer = query.apply(this, args);
      if (/INSERT INTO (data_requests|event_outbox)/.test(text)) written.push(answer.then(({ rowCount }) => rowCount));
      else if (loseCommit && written.length && text === "COMMIT") return answer.then(() => { throw new Error("Query read timeout"); });
      return answer;
    } as never);
    try {
      const answer = await server.post({ email, requestType: "delete", locale: "en", displayLocale: "de" });
      return { answer, asked, written: await Promise.all(written) };
    } finally {
      spy.mockRestore();
    }
  }

  it.each([["is answered", false], ["gets no answer", true]])("does the same work for every state of the address when the COMMIT %s: one statement writes both rows", async (_how, lost) => {
    const server = await instance();
    await form(server, "first@example.test"); // opens the connection and makes the salt of the day
    const fresh = await form(server, "second@example.test", lost);
    expect(fresh.answer).toMatchObject(lost ? { status: 503, text: expect.stringContaining('"storage_unavailable"') } : { status: 202, text: '{"status":"submitted"}' });
    const storing = fresh.asked.filter((text) => /INSERT INTO (data_requests|event_outbox)/.test(text));
    expect(storing).toHaveLength(2);
    expect(storing[0]).toMatch(/^INSERT INTO event_outbox [^;]* -- 3 values$/); // the place alone
    expect(storing[1]).toMatch(/^WITH request AS \(\s*INSERT INTO data_requests [\s\S]* RETURNING id, created_at\s*\)\s*INSERT INTO event_outbox [\s\S]* FROM request -- \d+ values$/);
    // One mail row each, and the second is made from the row of the request: all were written.
    expect(fresh.written).toEqual([1, 1]);
    const last = (place: string, request: string) => [
      "SAVEPOINT place_only", storing[0], `${place} SAVEPOINT place_only; SAVEPOINT new_request`, storing[1], `${request} SAVEPOINT new_request`, "COMMIT",
    ];
    expect(fresh.asked.slice(-6)).toEqual(last("ROLLBACK TO", "RELEASE"));
    // Only the words that keep the one and take back the other differ; they stand in the same places.
    const kept = { ...fresh, asked: [...fresh.asked.slice(0, -6), ...last("RELEASE", "ROLLBACK TO")] };
    expect(await form(server, "second@example.test", lost)).toEqual(kept);
    for (const kind of ["queued", "sent", "verified", "completed", "expired"] as const) {
      await request(kind, { email: `${kind}@example.test` });
      await sql("UPDATE request_gate_buckets SET hits = 1"); // the next forms of the day are still allowed
      const before = await state();
      const open = kind !== "completed" && kind !== "expired";
      expect([kind, await form(server, `${kind}@example.test`, lost)]).toEqual([kind, open ? kept : fresh]);
      const after = await state();
      expect([kind, ...["data_requests", "event_outbox"].map((table) => after[table].length - before[table].length)]).toEqual([kind, open ? 0 : 1, 1]);
    }
  });

  it("takes the same time for a known address as for a new one, compared in turns over a slow connection", async () => {
    const TRIP = 40;
    // A trip: something is asked after an answer has arrived. Several questions that leave together are one.
    let trips = 0;
    let asking = false;
    let newest: unknown; // The connection of an earlier server says goodbye when it was idle for 10 s: no question of this form.
    const direct = new URL(process.env.YULA_INTAKE_DATABASE_URL!);
    const line = createServer((site) => {
      const database = connect(Number(direct.port || 5432), direct.hostname.replace(/^\[|\]$/g, ""));
      // Otherwise the second small piece of an answer waits for the receipt of the first, up to 40 ms on Linux: as long as a trip, and not every time.
      site.setNoDelay(true);
      database.setNoDelay(true);
      newest = site;
      site.on("data", () => { if (site !== newest) return; if (!asking) trips += 1; asking = true; });
      site.on("error", () => database.destroy()).on("close", () => database.destroy()).pipe(database);
      database.on("data", (chunk) => setTimeout(() => { if (site === newest) asking = false; if (!site.destroyed) site.write(chunk); }, TRIP));
      database.on("error", () => site.destroy()).on("close", () => site.destroy());
    });
    await new Promise<void>((resolve) => line.listen(0, "127.0.0.1", resolve));
    const slow = Object.assign(new URL(direct), { hostname: "127.0.0.1", port: String((line.address() as AddressInfo).port) });
    vi.stubEnv("YULA_INTAKE_DATABASE_URL", slow.toString());
    try {
      let server: Awaited<ReturnType<typeof instance>>;
      const time = async (email: string): Promise<Timed> => {
        await sql("UPDATE request_gate_buckets SET hits = 1");
        trips = 0;
        const start = performance.now();
        expect(await server.post({ email, requestType: "delete", locale: "en" })).toMatchObject({ status: 202 });
        return { ms: performance.now() - start, trips };
      };
      const states = ["queued", "sent", "verified", "completed", "expired"] as const;
      const known: Record<string, Timed[]> = Object.fromEntries(states.map((state) => [state, []]));
      const fresh: Timed[] = [];
      let round = 0;
      const ask = async (rounds: number) => { for (const end = round + rounds; round < end; round += 1) {
        if (round % 12 === 0) { // one server takes only so many from one network, and so many forms would fill the day; until then the stored rows grow
          await sql("TRUNCATE data_requests, event_outbox CASCADE");
          server = await instance();
          await time(`first-${round}@example.test`); // opens the connection
        }
        const state = states[round % states.length];
        await request(state, { email: `known-${round}@example.test` });
        for (const kind of round % 2 ? ["known", "new"] as const : ["new", "known"] as const) {
          (kind === "new" ? fresh : known[state]).push(await time(`${kind}-${round}@example.test`));
        }
      } };
      await ask(6 * states.length);
      let said = tellsApart(known, fresh, TRIP);
      // Chance on a busy computer or a real delay? Twice as many answers more, once, and all together decide, the first ones included.
      const suspicion = onlySuspicion(said);
      if (suspicion) {
        await ask(12 * states.length);
        said = tellsApart(known, fresh, TRIP);
      }
      const all = Object.values(known).flat();
      // The console is muted in this file. This line is for the log of a green run too: figures only.
      process.stdout.write(`\n[time of an answer] usual: new ${usual(fresh).toFixed(1)} ms, known ${usual(all).toFixed(1)} ms (${
        states.map((state) => `${state} ${usual(known[state]).toFixed(1)}`).join(", ")}); trips: new ${[...new Set(fresh.map((one) => one.trips))]}, known ${
        [...new Set(all.map((one) => one.trips))]}, ${TRIP} ms each; answers: new ${fresh.length}, known ${all.length}${suspicion ? ", second look" : ""}\n`);
      expect(Math.min(...fresh.map(({ ms }) => ms))).toBeGreaterThan(3 * TRIP); // the slow connection is in use
      expect(said, JSON.stringify({ known, fresh })).toEqual([]);
    } finally {
      line.close();
    }
  }, 240_000);
});
