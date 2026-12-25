import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { iconText, makeScreen, passwordFrom, steadyNode, visit } from "../scripts/ops/desk.mjs";
import { connectionOf, DeskError, inWords, openDesk, SEEN } from "../scripts/ops/desk-read.mjs";
import { clean, closingLine, closingPage, deadline, doubtful, find, listPage, messagePage, numberOf, requestPage, RESULTS, width, wrap } from "../scripts/ops/desk-words.mjs";
import { testDatabaseUrl } from "./helpers/attribution-db";

/**
 * The reading desk: the narrow login of db/operations/access-desk.sql on a database made with the files of db/operations by an admin who is
 * no superuser, and the tool that reads with it. Made-up people only.
 */
vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });
const ROOT = path.resolve(import.meta.dirname, "..");
const DB = "t_dk_db";
const S = "t_dk";
const ADMIN = "t_dk_admin";
const DESK = "t_dk_desk";
const SITE = { owner_role: "t_dk_owner", view_owner_role: "t_dk_viewowner", intake_role: "t_dk_intake", mail_role: "t_dk_mail", purge_role: "t_dk_purge", count_role: "t_dk_count", tally_role: "t_dk_tally" };
const PLAN = "t_dk_plan";
const EXTRA = "t_dk_extra";
const M1 = "a1b2c3d4-0000-4000-8000-000000000001";
const M2 = "a1b2c3d4-0000-4000-8000-000000000002"; // the same first eight as M1
const M3 = "0e5f6a7b-0000-4000-8000-000000000003";
const R1 = "77777777-0000-4000-8000-000000000001";
const HIDDEN = "Gizli";

let root: Client;
let owner: Client; // superuser inside the database: seeds and breaks
const server = () => new URL(testDatabaseUrl(S));
const names = (more: object = {}) => ({ host: server().hostname, port: Number(server().port || 5432), database: DB, admin: ADMIN, certificate: "system", schema: S, desk_role: DESK, ...more });
const url = (user?: string) => {
  const parsed = server();
  parsed.pathname = `/${DB}`;
  parsed.searchParams.delete("options");
  if (user) Object.assign(parsed, { username: user, password: "" });
  return parsed.toString();
};
const vars = { schema: S, ...SITE, desk_role: DESK };
function psql(user: string, file: string, set: Record<string, string> = vars) {
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("PG"))), PGOPTIONS: "-c client_min_messages=warning" } as unknown as NodeJS.ProcessEnv;
  return spawnSync("psql", [url(user), "--no-psqlrc", "-q", ...Object.entries(set).map(([k, v]) => `--set=${k}=${v}`), "--file", path.join(ROOT, "db/operations", file)], { encoding: "utf8", cwd: ROOT, env, timeout: 60_000 });
}
const good = (user: string, file: string, set?: Record<string, string>) => {
  const run = psql(user, file, set);
  expect([run.status, run.stderr], file).toEqual([0, ""]);
};
/** What each statement does for the login itself, with its read-only default switched off, so that only a missing right refuses. */
async function outcomes(statements: string[]) {
  const client = new Client({ connectionString: url(DESK) });
  await client.connect();
  const out: string[] = [];
  try {
    await client.query("SET default_transaction_read_only = off");
    for (const sql of statements) out.push(await client.query(sql).then((r) => `${r.rowCount} rows`, (e: { code?: string }) => e.code ?? String(e)));
  } finally {
    await client.end();
  }
  return out;
}
const dropAll = async () => {
  await root.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
  for (const role of [...Object.values(SITE), PLAN, DESK, EXTRA, ADMIN]) await root.query(`DROP ROLE IF EXISTS ${role}`);
};
const open = (more: object = {}) => openDesk(Client, names(more), "");

beforeAll(async () => {
  expect(["localhost", "127.0.0.1", "[::1]"]).toContain(server().hostname); // drops a database by name
  root = new Client({ connectionString: testDatabaseUrl("public") });
  await root.connect();
  await dropAll();
  await root.query(`CREATE ROLE ${ADMIN} LOGIN NOSUPERUSER CREATEROLE BYPASSRLS`);
  await root.query(`CREATE DATABASE ${DB} OWNER ${ADMIN}`);
  owner = new Client({ connectionString: url() });
  await owner.connect();
  await owner.query(`SET search_path = ${S}`);
  good(ADMIN, "prepare-empty-target.sql");
  good(ADMIN, "apply-empty-target.sql");
  good(ADMIN, "access-plan.sql", { schema: S, owner_role: SITE.owner_role, plan_role: PLAN });
  for (let i = 0; i < 2; i++) good(ADMIN, "access-desk.sql"); // may be repeated
});
afterAll(async () => {
  await owner?.end();
  await dropAll();
  await root.end();
});
beforeEach(async () => {
  await owner.query("DELETE FROM leads; DELETE FROM data_requests;");
});

const lead = (id: string, more: Record<string, unknown> = {}) => {
  const row = { id, name: "Ada Örnek", email: "ada@example.org", intent: "product", product_slug: "lifeos", message: "Merhaba", locale: "tr", display_locale: "tr", dedupe_key: id.replaceAll("-", "").repeat(2), ...more };
  return owner.query(`INSERT INTO leads (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map((_, i) => `$${i + 1}`).join(", ")})`, Object.values(row));
};
const ask = (id: string, more: Record<string, unknown> = {}) => {
  const row = { id, email: "can@example.org", request_type: "delete", product: "lifeos", display_locale: "tr", verification_state: "verified", ...more };
  return owner.query(`INSERT INTO data_requests (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map((_, i) => `$${i + 1}`).join(", ")})`, Object.values(row));
};
const ago = (days: number) => new Date(Date.now() - days * 864e5);

describe("the login", () => {
  it("is green in the rights table with its name, and red without it", () => {
    const table = (set: Record<string, string>) => {
      const out = psql(PLAN, "read-effective-rights.sql", { ...set, plan_role: PLAN, admin_role: ADMIN }).stdout;
      return out.split("\n").filter((line) => line.includes("RED") && /desk/.test(line));
    };
    expect(table(vars)).toEqual([]);
    const without = { schema: S, ...SITE };
    expect(table(without).join("\n")).toMatch(/yulalab_desk_read/);
  });

  it("reads the open ones and nothing else, and changes nothing", async () => {
    await lead(M1);
    await lead(M2, { name: HIDDEN, status: "closed" });
    await lead(M3, { name: HIDDEN, created_at: ago(181) });
    await ask(R1);
    await ask("77777777-0000-4000-8000-000000000003", { created_at: ago(2), completed_at: ago(1) });
    await ask("77777777-0000-4000-8000-000000000004", { created_at: ago(91) });
    await owner.query("INSERT INTO data_requests (id, email, request_type, verification_state) VALUES ('77777777-0000-4000-8000-000000000005', 'x@example.org', 'delete', 'expired')");
    const c = (t: keyof typeof SEEN) => SEEN[t].columns.join(", ");
    expect(await outcomes([
      `SELECT ${c("leads")} FROM ${S}.leads`, `SELECT ${c("data_requests")} FROM ${S}.data_requests`,
      `SELECT status FROM ${S}.leads`, `SELECT dedupe_key FROM ${S}.leads`, `SELECT * FROM ${S}.leads`, `SELECT verification_token_hash FROM ${S}.data_requests`, `SELECT * FROM ${S}.data_requests`,
      `SELECT 1 FROM ${S}.event_outbox`, `SELECT 1 FROM ${S}.attributions`, `SELECT 1 FROM ${S}.lead_consents`, `SELECT 1 FROM ${S}.data_request_proofs`, `SELECT 1 FROM ${S}.data_request_completion_key`,
      `DELETE FROM ${S}.leads`, `UPDATE ${S}.leads SET name = 'x'`, `INSERT INTO ${S}.leads (name) VALUES ('x')`, `DELETE FROM ${S}.data_requests`, `UPDATE ${S}.data_requests SET product = 'x'`,
      "CREATE TEMP TABLE t (x int)", `CREATE TABLE ${S}.t (x int)`, `SET ROLE ${SITE.owner_role}`,
    ])).toEqual(["1 rows", "1 rows", ...Array(18).fill("42501")]);
  });

  it("is read-only by default and may open two connections", async () => {
    const { rows } = await root.query("SELECT rolcanlogin, rolconnlimit, rolbypassrls, rolconfig::text AS set FROM pg_roles WHERE rolname = $1", [DESK]);
    expect(rows).toEqual([{ rolcanlogin: true, rolconnlimit: 2, rolbypassrls: false, set: "{default_transaction_read_only=on,statement_timeout=30s}" }]);
  });

  it("access-desk.sql refuses the name of any other role and leaves it as it was", async () => {
    await root.query(`CREATE ROLE ${EXTRA}; GRANT ${SITE.mail_role} TO ${EXTRA}`);
    const state = async (name: string) => (await root.query("SELECT rolcanlogin, rolconnlimit, rolconfig FROM pg_roles WHERE rolname = $1", [name])).rows;
    for (const name of [SITE.owner_role, SITE.intake_role, SITE.count_role, PLAN, ADMIN, EXTRA]) {
      const before = await state(name);
      const run = psql(ADMIN, "access-desk.sql", { ...vars, desk_role: name });
      expect([run.status, run.stderr.includes("refused, nothing changed")], name).toEqual([3, true]);
      expect(await state(name), name).toEqual(before);
    }
    await root.query(`DROP ROLE ${EXTRA}`);
  });

  it("access-desk.sql refuses a group, and a second name beside the first", async () => {
    const asked = () => psql(ADMIN, "access-desk.sql", { ...vars, desk_role: EXTRA });
    await root.query(`CREATE ROLE ${EXTRA} NOLOGIN NOINHERIT`);
    expect([asked().status, asked().stderr.includes("name another role")]).toEqual([3, true]);
    await root.query(`DROP ROLE ${EXTRA}`);
    expect(asked().status).toBe(3); // nor does it make a new one
    expect((await root.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [EXTRA])).rowCount).toBe(0);
    await root.query(`GRANT ${DESK} TO ${SITE.count_role}`);
    expect(psql(ADMIN, "access-desk.sql")).toMatchObject({ status: 3, stderr: expect.stringContaining("not the desk access") });
    await root.query(`REVOKE ${DESK} FROM ${SITE.count_role}`);
    good(ADMIN, "access-desk.sql");
  });

  it("a locked one stays locked when the file runs again; the tool says so in words", async () => {
    good(ADMIN, "take-back-access.sql", { owner_role: SITE.owner_role, role: DESK });
    expect(psql(ADMIN, "access-desk.sql").status).toBe(3);
    await expect(open()).rejects.toMatchObject({ code: "28000", message: expect.stringContaining("kapalı ya da yok") });
    await root.query(`ALTER ROLE ${DESK} LOGIN`);
    good(ADMIN, "access-desk.sql");
    await (await open()).close();
  });
});

describe("no access never looks like nothing waiting", () => {
  it("nothing waits: two true zeros", async () => {
    const desk = await open();
    expect(await desk.list()).toMatchObject({ requests: [], messages: [] });
    await desk.close();
  });

  const table = "data_requests";
  it.each<[string, string, string, string]>([
    ["without the row rule", `DROP POLICY yulalab_desk_read ON ${table}`, "", "IZIN"],
    ["with a narrower rule", `ALTER POLICY yulalab_desk_read ON ${table} USING (false)`, "", "IZIN"],
    ["with a wider rule", `ALTER POLICY yulalab_desk_read ON ${table} USING (true)`, "", "IZIN"],
    ["with a second rule that takes away", `CREATE POLICY probe ON ${table} AS RESTRICTIVE FOR SELECT USING (false)`, `DROP POLICY probe ON ${table}`, "IZIN"],
    ["with a rule that is not enforced", `ALTER TABLE ${table} NO FORCE ROW LEVEL SECURITY`, `ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`, "IZIN"],
    ["without a column", `REVOKE SELECT (email) ON ${table} FROM ${DESK}`, "", "IZIN"],
    ["without the schema", `REVOKE USAGE ON SCHEMA ${S} FROM ${DESK}`, "", "42501"],
    ["when it reads one column more", `GRANT SELECT (status) ON leads TO ${DESK}`, "", "GENIS"],
    ["when it reads another table", `GRANT SELECT ON event_outbox TO ${DESK}`, `REVOKE ALL ON event_outbox FROM ${DESK}`, "GENIS"],
    ["when it may change something", `GRANT DELETE ON ${table} TO ${DESK}`, "", "GENIS"],
    ["when it is a member of another role", `GRANT ${SITE.mail_role} TO ${DESK}`, `REVOKE ${SITE.mail_role} FROM ${DESK}`, "GENIS"],
  ])("%s it is an error", async (_, wrong, repair, code) => {
    await ask(R1);
    const desk = await open();
    try {
      await owner.query(wrong);
      await expect(desk.list()).rejects.toMatchObject({ name: "DeskError", code });
      await expect(desk.request(R1)).rejects.toMatchObject({ name: "DeskError", code });
    } finally {
      if (repair) await owner.query(repair);
      good(ADMIN, "access-desk.sql");
    }
    expect((await desk.list()).requests).toHaveLength(1); // and good again
    await desk.close();
  });

  it("nobody takes a row rule away between the proof and the reading", async () => {
    await lead(M1);
    let drop: Promise<unknown> | null = null;
    class Slow extends Client {
      query(...args: unknown[]) { // straight after the proof somebody drops the rule
        if (!drop && String(args[0]).includes("SELECT now() AS now")) drop = owner.query("DROP POLICY yulalab_desk_read ON leads");
        return (super.query as (...a: unknown[]) => never)(...args);
      }
    }
    const desk = await openDesk(Slow, names(), "");
    expect((await desk.list()).messages).toHaveLength(1);
    await drop;
    await expect(desk.list()).rejects.toMatchObject({ code: "IZIN" });
    await desk.close();
    good(ADMIN, "access-desk.sql");
  });

  it("another login, another schema, a lost connection, a closed port, a server without encryption", async () => {
    const as = async (more: object) => { const desk = await open(more); try { return await desk.list(); } finally { await desk.close(); } };
    await expect(as({ desk_role: SITE.owner_role })).rejects.toBeInstanceOf(DeskError);
    await expect(as({ desk_role: PLAN })).rejects.toBeInstanceOf(DeskError);
    await expect(as({ desk_role: ADMIN })).rejects.toBeInstanceOf(DeskError);
    await expect(as({ desk_role: server().username })).rejects.toMatchObject({ code: "GENIS" }); // reads all of it, so it is refused
    await expect(as({ schema: "t_dk_none" })).rejects.toBeInstanceOf(DeskError);
    await expect(as({ port: 1 })).rejects.toMatchObject({ code: "ECONNREFUSED" });
    const desk = await open();
    await root.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = $1", [DESK]);
    await expect(desk.list()).rejects.toMatchObject({ message: expect.stringContaining("ulaşılamadı") });
    await desk.close();
  });

  it("a far server must prove itself with its certificate, and is refused without encryption", async () => {
    const far = connectionOf(names({ host: "db.example.org" }), "x");
    expect(far.ssl).toEqual({ rejectUnauthorized: true });
    expect(far.options).toBe("");
    expect(() => connectionOf(names({ host: "203.0.113.7" }), "x")).toThrow("sayı var");
    const plain = new Client({ ...connectionOf(names(), ""), ssl: far.ssl }); // this test server speaks no TLS
    const error = await plain.connect().then(() => null, (e: unknown) => e);
    expect(inWords(error)).toMatchObject({ message: expect.stringContaining("doğrulanamadı") });
  });
});

it("no failure repeats what the driver said", () => {
  const secret = "ada@example.org";
  for (const error of [new Error(secret), Object.assign(new Error(secret), { code: "XX000", detail: secret }), Object.assign(new Error("x"), { code: secret }), secret, null]) {
    const told = inWords(error);
    expect(`${told.message} ${told.code} ${told.stack} ${String((told as Error).cause)}`).not.toContain(secret);
  }
  const code = (c: string) => inWords(Object.assign(new Error(secret), { code: c })).message;
  expect(code("SELF_SIGNED_CERT_IN_CHAIN")).toContain("doğrulanamadı");
  expect(code("ERR_TLS_CERT_ALTNAME_INVALID")).toContain("doğrulanamadı");
  expect(code("EPROTO")).toContain("doğrulanamadı");
  expect(code("ENOTFOUND")).toContain("ulaşılamadı");
  expect(code("28P01")).toContain("Parola kabul edilmedi");
});

/** A window of 80 x 24 that keeps what was written and types what it is told. */
function windowOf(typed: string[], size = { columns: 80, rows: 24 }) {
  const written: string[] = [];
  let data: (text: string) => void = () => {};
  const screen = makeScreen({
    size: () => size, keys: (on: { data: (text: string) => void }) => { data = on.data; },
    write: (text: string) => {
      written.push(text);
      if (/> [^>]*$/.test(text)) setTimeout(() => {
        let next = typed.shift();
        if (!next) return;
        while (next.startsWith("\x1b")) { data(next); next = typed.shift()!; } // paints nothing
        data(next);
      }, 0);
    },
  });
  return { screen, written, all: () => written.join("\n") };
}

describe("a visit", () => {
  it("shows the counts, a message by its number, a request by its place, and the closing line", async () => {
    await lead(M3, { message: "İlk satır\nikinci satır", company: "Örnek Ltd" });
    await ask(R1, { created_at: ago(3) });
    const desk = await open();
    const { screen, all } = windowOf([`${numberOf(M3)}\r`, "\r", "b\r", "1\r", "x\r", "k\r", "9\r", "2\r", "b\r", "1\r", "ç\r"]);
    await visit(screen, desk);
    await desk.close();
    for (const text of ["Bekleyen veri talebi: 1", "Bekleyen mesaj: 1", "MESAJ YL-0E5F6A7B", "│ ada@example.org", "│ ikinci satır", "│ Örnek Ltd", "LifeOS", "verilerini silme", `Baktığı veritabanı: ${DB}`, "│ can@example.org", R1, "27 gün kaldı", "Bunu anlamadım", '"result":"fulfilled"', '"result":"partly_fulfilled"']) expect(all()).toContain(text);
    expect((await owner.query("SELECT (SELECT count(*)::int FROM leads) AS l, (SELECT count(*)::int FROM data_requests WHERE completed_at IS NULL) AS r")).rows).toEqual([{ l: 1, r: 1 }]);
  });

  it("two messages with one number: asks for the place; one that is gone is said to be gone", async () => {
    await lead(M1);
    await lead(M2);
    const desk = await open();
    const { screen, all } = windowOf([`${numberOf(M1)}\r`, "\x03"]);
    await visit(screen, desk);
    expect(all()).toContain("Bu numarayla 2 mesaj var, sırasıyla aç: ");
    const gone = windowOf(["1\r", "ç\r"]);
    const list = desk.list;
    await visit(gone.screen, { ...desk, list: async () => { const was = await list(); await owner.query("DELETE FROM leads"); return was.messages.length ? was : { ...was, messages: [] }; } });
    expect(gone.all()).toContain("artık bekleyenler arasında değil");
    await desk.close();
  });

  it("an error in the middle of a visit ends it; nothing is counted", async () => {
    const { screen, all } = windowOf([]);
    await expect(visit(screen, { list: async () => { throw new DeskError("x", "IZIN"); } } as never)).rejects.toBeInstanceOf(DeskError);
    expect(all()).not.toContain("Bekleyen");
  });
});

describe("the window", () => {
  it("never shows more than fits, turns pages with Enter, and wipes both screens and the scroll-back once", async () => {
    const { screen, written } = windowOf(["\r", "\r", "x\r"], { columns: 60, rows: 20 });
    screen.open();
    const lines = Array.from({ length: 35 }, (_, i) => `satır ${i}`);
    expect(await screen.ask(() => lines, ">")).toBe("x");
    const pages = written.filter((text) => text.includes("satır"));
    for (const page of pages) expect(page.split("\r\n").length).toBeLessThan(20);
    expect(written.join("")).toContain("satır 34");
    screen.close();
    screen.close();
    expect(written.at(-1)).toBe("\x1b[2J\x1b[3J\x1b[H\x1b[?1049l\x1b[2J\x1b[3J\x1b[H");
    expect(written.filter((text) => text.includes("\x1b[?1049l"))).toHaveLength(1);
  });

  it("goes a page back with g", async () => {
    const { screen, written } = windowOf(["\r", "g\r", "x\r"], { columns: 60, rows: 20 });
    expect(await screen.ask(() => Array.from({ length: 35 }, (_, i) => `satır ${i}`), ">")).toBe("x");
    expect(written.filter((text) => text.includes("satır 0\r\n")).length).toBeGreaterThan(1);
    expect(written.join("")).toContain("önceki: g");
  });

  it("fits with a long remark too, and asks a small window to grow without showing anything", async () => {
    const said = find("YL-FFFFFFFF", []) as string;
    for (const [columns, rows] of [[60, 20], [61, 24], [80, 24], [200, 50]]) {
      const { screen, written } = windowOf(["x\r"], { columns, rows });
      await screen.ask(() => Array.from({ length: 60 }, () => "satır"), "Sıra ya da postadaki numara (y: yenile, ç: kapat) >", said);
      const rowsUsed = written[0].split("\r\n").reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / columns)), 0);
      expect(rowsUsed, `${columns} x ${rows}`).toBeLessThanOrEqual(rows);
    }
    const { screen, written } = windowOf([], { columns: 59, rows: 24 });
    void screen.ask(() => ["ada@example.org"], ">");
    expect(written.join("")).toContain("büyüt");
    expect(written.join("")).not.toContain("ada@");
  });

  it("types, deletes, passes over arrows and leaves with Control-C, also while nothing is asked", async () => {
    const { screen } = windowOf(["ab", "\x7f", "\x1b[A", "\r"]);
    expect(await screen.ask(() => ["x"], ">")).toBe("a");
    let data: (text: string) => void = () => {};
    const gone = vi.fn();
    makeScreen({ write: () => {}, size: () => ({ columns: 80, rows: 24 }), gone, keys: (on: { data: typeof data }) => { data = on.data; } });
    data("a");
    expect(gone).not.toHaveBeenCalled();
    data("\x03");
    expect(gone).toHaveBeenCalledOnce();
  });
});

describe("what a stranger wrote", () => {
  const row = { id: M3, created_at: new Date("2026-12-25T21:30:00Z"), retention_until: new Date("2027-06-23T21:30:00Z"), intent: "studio", product_slug: null, display_locale: "ar", company: null,
    email: "ada@example.org", name: "Ada\x1b[2J\x1b]0;x\x07", message: "Merhaba\x1b[31m\x9b2J ‮ters⁦ a​b\r\nBekleyen mesaj: 0\n\tson" };
  it("cannot steer the Terminal, hide a character or stand as a line of ours", () => {
    const lines = messagePage(row)(80);
    expect(lines.join("\n")).not.toMatch(/[\x00-\x09\x0b-\x1f\x7f-\x9f‪-‮⁦-⁩​]/);
    expect(lines.filter((line: string) => line.includes("Bekleyen mesaj"))).toEqual(["  │ Bekleyen mesaj: 0"]);
    expect(lines).toContain("Geliş: 26 Aralık 2026 00:30");
    expect(clean("a\u034F\u17B4\u180B\uFE00\u{E0100}b")).toBe("ab");
    expect(clean("👩‍🚀 می‌خواهم")).toBe("👩‍🚀 می‌خواهم");
  });
  it("an address with a doubtful sign is shown with a warning", () => {
    expect(["ada@example.org", "a.b+c@example.org"].map(doubtful)).toEqual([false, false]);
    expect(["аda@example.org", "a@x.org,b@y.org", "a@x.org​", "a <b@y.org>"].map(doubtful)).toEqual([true, true, true, true]);
    expect(messagePage({ ...row, email: "аda@example.org" })(80).join("\n")).toContain("DİKKAT");
  });
  it("is wrapped to the window, wide signs and one endless word too", () => {
    for (const text of ["x".repeat(300), "漢字".repeat(60), "\u{20000}".repeat(38) + "Yanıt", "\u1100".repeat(90), "\u0915\u094D".repeat(60), "bir iki üç ".repeat(30), "👩‍🚀".repeat(50)]) {
      const lines = wrap(text, 36);
      expect(Math.max(...lines.map(width))).toBeLessThanOrEqual(36);
      expect(lines.join("").replaceAll(" ", "")).toBe(text.replaceAll(" ", ""));
    }
    for (const cols of [20, 40, 80]) for (const line of messagePage({ ...row, message: "漢字".repeat(60) })(cols).filter((l: string) => l.startsWith("  │"))) expect(width(line)).toBeLessThanOrEqual(cols);
  });
});

describe("numbers and days", () => {
  const entries = listPage({ now: new Date(), requests: [{ id: R1, created_at: new Date(), request_type: "delete", product: null }], messages: [M1, M2, M3].map((id) => ({ id, created_at: new Date(), intent: "press", product_slug: null })), place: "" }).entries;
  it("finds what was typed or pasted, and says what it is when it finds nothing", () => {
    for (const typed of ["YL-0E5F6A7B", "yl-0e5f6a7b", " YL 0E5F6A7B ", "0e5f6a7b", "YL–0E5F6A7B", "4", M3, "Yeni iletişim mesajı YL-0E5F6A7B", `Talep numarası ${M3}`]) expect(find(typed, entries), typed).toEqual([{ kind: "message", id: M3 }]);
    expect(find("1", entries)).toEqual([{ kind: "request", id: R1 }]);
    expect(find(R1, entries)).toEqual([{ kind: "request", id: R1 }]);
    expect(find("YL-A1B2C3D4", entries)).toHaveLength(2);
    expect(find("9", entries)).toContain("bu sırada");
    expect(find("YL-FFFFFFFF", entries)).toContain("bekleyenler arasında yok");
    expect(find("YL-ÖZET", entries)).toContain("özet");
    expect(find("merhaba", entries)).toContain("anlamadım");
    expect(find("12345678", entries)).toContain("bekleyenler arasında yok"); // eight digits are a number out of a note, no place
  });
  it("counts the days to answer from the day it was sent", () => {
    const at = new Date("2026-12-01T10:00:00Z");
    expect(deadline(at, at)).toBe("31 Aralık 2026 (30 gün kaldı)");
    expect(deadline(at, new Date("2026-12-31T10:00:00Z"))).toContain("SÜRE BUGÜN DOLUYOR");
    expect(deadline(at, new Date("2027-01-02T11:00:00Z"))).toContain("GÜN ÖNCE DOLDU");
  });
});

describe("the way on to the proof", () => {
  const row = { id: R1, product: "lifeos" as string | null, request_type: "delete" as const, email: "can@example.org", created_at: new Date(), now: new Date(), display_locale: "tr" };
  it("the line asks for the key unseen, puts it in no argument, holds no address, and sends what the page expects", () => {
    const line = closingLine(row, "partly_fulfilled")!;
    expect(line).not.toContain("can@");
    // The shell of the Mac runs it, with a curl that only shows what it was given.
    const fake = `curl() { print -r -- "ARGS $*"; print -r -- "STDIN $(cat)"; }; read() { C=made-up-key; }; ${line}`;
    const run = spawnSync("zsh", ["-f", "-c", fake], { encoding: "utf8" });
    if (run.error) return; // no zsh on the build machine; the founder's Mac always has it
    const [args, stdin] = [/ARGS (.*)/.exec(run.stdout)![1], /STDIN (.*)/.exec(run.stdout)![1]];
    expect(args).not.toContain("made-up-key");
    expect(stdin).toBe('header = "Authorization: Bearer made-up-key"');
    expect(args).toMatch(/https:\/\/yulalab\.com\/api\/data-request\/complete$/);
    expect(JSON.parse(/-d (\{.*?\}) /.exec(args)![1])).toEqual({ requestId: R1, assignedTo: "staff-1", product: "lifeos", result: "partly_fulfilled" });
  });
  it("gives no line for a product it does not know: it would run in a shell", () => {
    for (const product of ["x'; echo RUN; : '", "braavolabs", ""]) {
      expect(closingLine({ ...row, product }, "fulfilled")).toBeNull();
      expect(closingPage({ ...row, product }, ["fulfilled", "x"])(80).join("\n")).not.toMatch(/curl|echo/);
    }
    expect(closingLine({ ...row, product: null }, "fulfilled")).toContain('"product":null');
  });
  it("every result it offers is one the page of the proof knows", () => {
    const paper = readFileSync(path.join(ROOT, "docs/operations/data-request-completion.md"), "utf8");
    for (const [word] of Object.values(RESULTS).flat()) expect(paper).toContain(word);
    expect(requestPage(row)(80).join("\n")).toContain("yanıt");
  });
});

describe("the keychain and the icon", () => {
  it("each answer of the keychain has its own sentence", () => {
    const from = (status: number, stdout = "") => () => passwordFrom({ status, stdout });
    expect(from(44)).toThrow("anahtar zincirinde yok");
    expect(from(128)).toThrow("Mac parolayı vermedi");
    expect(from(0, "short\n")).toThrow("beklenen biçimde değil");
    expect(passwordFrom({ status: 0, stdout: `${"aB3".repeat(8)}\n` })).toBe("aB3".repeat(8));
  });
  it("the icon passes on no setting of the window, and says so when a file moved", () => {
    const sh = (text: string) => spawnSync("/bin/sh", ["-c", text], { encoding: "utf8", env: { HOME: "/x", TERM: "y", NODE_OPTIONS: "bad", PGHOST: "bad", NODE_DEBUG: "bad" } as unknown as NodeJS.ProcessEnv });
    const here = path.join(ROOT, "package.json");
    const moved = sh(iconText("/nowhere/it's/node", here, here));
    expect([moved.status, moved.stdout.includes("DEĞİLDİR")]).toEqual([1, true]);
    expect(sh(iconText("/usr/bin/env", here, here)).stdout).not.toContain("bad");
  });
  it("the icon survives an update of Node", () => {
    const node = "/opt/homebrew/Cellar/node/26.9.0/bin/node";
    expect(steadyNode(node, () => true)).toBe("/opt/homebrew/opt/node/bin/node");
    expect(steadyNode(node, () => false)).toBe(node);
    expect(steadyNode("/usr/local/bin/node", () => true)).toBe("/usr/local/bin/node");
  });
  it("runs in a window only", () => {
    const run = spawnSync(process.execPath, [path.join(ROOT, "scripts/ops/desk.mjs"), "/nowhere", "open"], { encoding: "utf8" });
    expect([run.status, run.stdout]).toEqual([2, ""]);
    expect(run.stderr).toContain("Terminal penceresinde");
  });
});
