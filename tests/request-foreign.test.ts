import "./helpers/sender-sendgrid";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { describe, expect, it, vi } from "vitest";
import { deriveDataRequestToken, hashDataRequestToken } from "@/server/data-request-token";
import { linkOf } from "./helpers/request-link";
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
      // A refused duplicate changes the counters of the sender's network (hour and day), and nothing else.
      const after = await state();
      expect([kind, changed(before, after)]).toEqual([kind, [
        ...(stored ? ["data_requests", "event_outbox"] : []), "request_gate_buckets", ...(kind === null ? ["request_gate_salts"] : []), // the salt of the day, once
      ]]);
      for (const table of ["data_requests", "event_outbox"]) {
        expect(after[table]).toEqual(expect.arrayContaining(before[table]));
        expect(after[table]).toHaveLength(before[table].length + (stored ? 1 : 0));
      }
      expect(await sql("SELECT scope, hits FROM request_gate_buckets ORDER BY scope")).toEqual([{ scope: "dsr_ip_day", hits: 1 }, { scope: "dsr_ip_hour", hits: 1 }]);
    }
    expect([...answers].map((answer) => JSON.parse(answer))).toMatchObject([{ status: 202, text: '{"status":"submitted"}' }]);
  });

  it("does the same work in the database for every state of the address: both rows written, one commit", async () => {
    const server = await instance();
    const work = (email: string) => statements(() => server.post({ email, requestType: "delete", locale: "en", displayLocale: "de" }));
    await work("first@example.test"); // opens the connection and makes the salt of the day
    const fresh = await work("second@example.test");
    expect(fresh.filter((text) => /INSERT INTO (data_requests|event_outbox)/.test(text))).toHaveLength(2);
    expect(fresh.slice(-2)).toEqual(["RELEASE SAVEPOINT new_request", "COMMIT"]);
    const kept = [...fresh.slice(0, -2), "ROLLBACK TO SAVEPOINT new_request", "COMMIT"];
    expect(await work("second@example.test")).toEqual(kept);
    for (const kind of ["queued", "sent", "verified", "completed", "expired"] as const) {
      await request(kind, { email: `${kind}@example.test` });
      await sql("UPDATE request_gate_buckets SET hits = 1"); // the next forms of the day are still allowed
      const open = kind !== "completed" && kind !== "expired";
      expect([kind, await work(`${kind}@example.test`)]).toEqual([kind, open ? kept : fresh]);
    }
  });
});
