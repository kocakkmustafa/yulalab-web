import { execFile } from "node:child_process";
import { connect, createServer, type Server } from "node:net";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { POST as event } from "@/app/api/events/route";
import { POST as speed } from "@/app/api/field-speed/route";
import { GET as purge } from "@/app/api/purge/route";
import { resetPool } from "@/server/db";
import { resetRateLimit } from "@/server/rate-limit";
import { resetTally } from "@/server/tally";
import { testDatabaseUrl } from "./helpers/attribution-db";
import { openRoleDatabase, type RoleDatabase } from "./helpers/role-database";

/**
 * YL-079: the count from end to end, every part with its own login: a message of the browser, the stored line, the three reports,
 * the day it has to go, the daily deletion, and the reports again. The parts themselves have their own files.
 */
const S = "t_chain";
const SHA = "c4".repeat(20);
const SECRET = "test-only-chain-0123456789abcdef";
let db: RoleDatabase;
const url = (user: string) => {
  const address = new URL(testDatabaseUrl(S));
  address.searchParams.delete("options");
  return Object.assign(address, { pathname: `/${S}_db`, username: user, password: "" }).toString();
};
/** Stands in for a provider's pooler: it passes everything on, only the startup options do not arrive. */
let pooler: Server;
const openPooler = (to: URL) => new Promise<Server>((ready) => {
  const server = createServer((from) => {
    from.once("data", (first) => {
      const sent = first.subarray(8).toString("utf8").split("\0");
      const kept: string[] = [];
      for (let i = 0; sent[i]; i += 2) if (sent[i] !== "options") kept.push(sent[i], sent[i + 1]);
      const body = Buffer.from(`${kept.join("\0")}\0\0`);
      const head = Buffer.from(first.subarray(0, 8));
      head.writeInt32BE(8 + body.length, 0);
      const on = connect(Number(to.port), to.hostname, () => { on.write(Buffer.concat([head, body])); from.pipe(on).pipe(from); });
      on.on("error", () => from.destroy());
      from.on("error", () => on.destroy());
    });
  }).listen(0, "127.0.0.1", () => ready(server));
});
const throughPooler = () => Object.assign(new URL(url(db.role.count)), { hostname: "127.0.0.1", port: String((pooler.address() as { port: number }).port) }).toString();
const report = async (name: string, address = url(db.role.count)) => (await promisify(execFile)(process.execPath, ["--import", "tsx", `scripts/ops/${name}-report.ts`], {
  cwd: path.resolve(import.meta.dirname, ".."), env: { ...process.env, YULA_COUNT_DATABASE_URL: address, YULA_DATABASE_SCHEMA: S },
})).stdout;

beforeAll(async () => {
  db = await openRoleDatabase(S);
  pooler = await openPooler(new URL(url(db.role.count)));
  for (const [name, value] of Object.entries({
    YULA_DATABASE_SCHEMA: S, YULA_TALLY_DATABASE_URL: url(db.role.tally), YULA_PURGE_DATABASE_URL: url(db.role.purge),
    ATTRIBUTION_SECRET: SECRET, CRON_SECRET: SECRET, YULA_PURGE_ENABLED: "1", YULA_BUILD_SHA: SHA,
    NEXT_PUBLIC_ATTRIBUTION_ENABLED: "1", NEXT_PUBLIC_FIELD_SPEED_ENABLED: "1", EVENTS_V2_ENABLED: "1",
  })) vi.stubEnv(name, value);
  resetRateLimit();
  resetTally();
}, 180_000);
afterAll(async () => {
  await resetPool("tally");
  await resetPool("purge");
  vi.unstubAllEnvs();
  pooler?.close();
  await db?.close();
}, 60_000);

const post = (handler: typeof event, name: string, cookie: string, body: object) => handler(new Request(`https://yulalab.com/api/${name}`, {
  method: "POST", body: JSON.stringify(body),
  headers: { "content-type": "application/json", origin: "https://yulalab.com", "sec-fetch-site": "same-origin", cookie },
})).then((answer) => answer.status);
const visit = (tab: string, name: string, more: object = {}, cookie = "yula_count_visits=yes") =>
  post(event, "events", cookie, { v: 1, event: name, locale: "tr", page: "/tr", session: tab.repeat(16), ...more });
const lines = (text: string) => text.split("\n").filter((line) => /^\d{4}-\d\d-\d\d /.test(line)).map((line) => line.slice(10).trim().replace(/\s+/g, " "));

it("what a visitor allowed is in the reports, what they refused is nowhere, and the daily deletion takes the old lines out of both", async () => {
  expect(await report("visit")).toContain("\nno visit stored\n");
  expect(await report("purge-count")).toContain("A deletion now would take 0 rows. ZERO: every table was read.");

  // Two tabs that said yes, one of them opens a product twice; one no, one without an answer.
  const lifeos = { product: "lifeos", page: "/tr/projects/lifeos" };
  expect([
    await visit("a1", "home_view"), await visit("a1", "product_view", lifeos), await visit("a1", "product_view", lifeos), await visit("b2", "home_view"),
    await visit("c3", "home_view", {}, "yula_count_visits=no"), await visit("d4", "home_view", {}, "yula_count_speed=yes"),
  ]).toEqual([202, 202, 202, 202, 204, 204]);
  const values = { v: 1, release: SHA, device: "phone", page: "home", lcp: 2300, inp: 190, cls: 8 };
  expect([
    await post(speed, "field-speed", "yula_count_speed=yes", values), await post(speed, "field-speed", "yula_count_speed=yes", values),
    await post(speed, "field-speed", "yula_count_speed=no", values), await post(speed, "field-speed", "yula_count_visits=yes", values),
  ]).toEqual([202, 202, 204, 204]);

  const today = ["any event 2 visits 4 messages", "home_view 2 visits 2 messages", "product_view · lifeos 1 visits 2 messages"];
  expect(lines(await report("visit"))).toEqual(today);
  expect((await db.admin.query("SELECT sum(hits)::int AS n FROM field_speed_counts")).rows).toEqual([{ n: 2 }]);
  expect(await report("field-speed")).not.toContain("p75"); // the running week is in no report

  // The lines as they look after their time: one tab 30 days on, the speeds of a week that is over, 119 more of them, and one week past its 13.
  await db.admin.query(`UPDATE attributions SET created_at = created_at - interval '30 days', purge_at = purge_at - interval '30 days' WHERE event_name = 'product_view'`);
  await db.admin.query(`INSERT INTO field_speed_counts (week, device, page, metric, value, hits)
    SELECT date_trunc('week', now() AT TIME ZONE 'UTC')::date - 7 * w, 'phone', 'home', 'lcp', 2300, 120 FROM unnest(ARRAY[1, 15]) w`);
  expect(await report("field-speed")).toMatch(/^LCP phone +p75 <= 2300 ms +good +\(n = 120 or a few more\)$/m);
  const due = await report("purge-count");
  expect([/^attributions +2 /m.test(due), /^field_speed_counts +1 /m.test(due)]).toEqual([true, true]);
  expect(due).toContain("A deletion now would take 3 rows");

  const daily = async () => (await purge(new Request("https://yulalab.com/api/purge", { headers: { authorization: `Bearer ${SECRET}` } }))).json();
  expect(await daily()).toMatchObject({ purged: 2, speedCounts: 1, purgedLeads: 0, purgedDataRequests: 0 });
  expect(await daily()).toMatchObject({ purged: 0, speedCounts: 0 });

  expect(await report("purge-count")).toContain("A deletion now would take 0 rows. ZERO: every table was read.");
  expect(lines(await report("visit"))).toEqual(["any event 2 visits 2 messages", "home_view 2 visits 2 messages"]);
  expect(await report("field-speed")).toMatch(/^LCP phone +p75 <= 2300 ms/m);

  // The same three through a pooler that keeps the startup options for itself.
  const untimed = (text: string) => text.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/, "now");
  for (const name of ["visit", "field-speed", "purge-count"]) expect(untimed(await report(name, throughPooler())), name).toBe(untimed(await report(name)));
}, 120_000);
