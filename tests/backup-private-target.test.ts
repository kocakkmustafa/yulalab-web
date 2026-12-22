import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sign } from "../scripts/backup/private-target.mjs";
import { startPretendTarget } from "./helpers/pretend-target";

/**
 * YL-055: scripts/backup/private-target.mjs against a pretended private storage on this machine. No tool, no network. The
 * same path with real pg_dump, age and PostgreSQL is scripts/backup/proof.mjs (workflow backup-proof.yml).
 */
const ROOT = path.resolve(import.meta.dirname, "..");
const TOOL = path.join(ROOT, "scripts/backup/private-target.mjs");
const dir = mkdtempSync(path.join(tmpdir(), "yula-private-target-"));
let target: Awaited<ReturnType<typeof startPretendTarget>>;
let number = 0;

beforeAll(async () => { target = await startPretendTarget(); });
beforeEach(() => { target.setFault(""); target.copies.clear(); target.state.pageSize = 1000; });
afterAll(async () => { await target.close(); rmSync(dir, { recursive: true, force: true }); });

function run(args: string[], env: Record<string, string> = {}, flag = ["--throwaway-target"]) {
  return new Promise<{ status: number | null; out: string; err: string }>((resolve) => {
    const child = spawn(process.execPath, [TOOL, ...args, ...flag], { env: { PATH: process.env.PATH ?? "", ...target.env, ...env } as unknown as NodeJS.ProcessEnv });
    let [out, err] = ["", ""];
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("close", (status) => {
      // Whatever happens: no address, access or bucket in the output.
      for (const value of [target.origin, "127.0.0.1", "pretend-", "copies/"]) expect(out + err).not.toContain(value);
      resolve({ status, out, err });
    });
  });
}

const stamp = (hoursAgo: number) => new Date(Date.now() - hoursAgo * 3_600_000).toISOString().replace(/[-:]|\.\d{3}/g, "");
function copy(hoursAgo = 0, head = "age-encryption.org/v1\n", bytes = 300_000) {
  const name = `yula-backup-${stamp(hoursAgo)}-${++number}.dump.age`;
  const body = Buffer.concat([Buffer.from(head), randomBytes(bytes)]);
  writeFileSync(path.join(dir, name), body);
  return { name, file: path.join(dir, name), body, sha256: createHash("sha256").update(body).digest("hex") };
}
const fetched = () => mkdtempSync(path.join(dir, "get-"));

describe("signature", () => {
  it("equals the example AWS publishes for GET Object with a range", () => {
    const signed = sign({
      method: "GET", url: new URL("https://examplebucket.s3.amazonaws.com/test.txt"), headers: { range: "bytes=0-9" },
      payloadHash: createHash("sha256").update("").digest("hex"),
      keyId: ["AKIAIOSFODNN7", "EXAMPLE"].join(""), secret: ["wJalrXUtnFEMI/K7MDENG", "bPxRfiCYEXAMPLEKEY"].join("/"),
      region: "us-east-1", now: new Date("2013-05-24T00:00:00Z"),
    });
    expect(signed.authorization).toContain("Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41");
  });
});

describe("put", () => {
  it("sends the copy, reads it back whole and asks twice without an access", async () => {
    const c = copy();
    const r = await run(["put", c.file]);
    expect(r.err).toBe("");
    expect(r.status).toBe(0);
    expect(r.out).toContain(`stored and read back: ${c.name}\nbytes=${c.body.length}\nsha256=${c.sha256}`);
    expect(target.copies.get(`site/${c.name}`)?.body.equals(c.body)).toBe(true);
    expect(target.state.requests).toEqual(["GET (list) without access", "GET (list)", `HEAD site/${c.name}`, `PUT site/${c.name}`, `GET site/${c.name}`, `GET site/${c.name} without access`]);
  });

  it.each([
    ["full", "the target is full", 1], ["full-hangs-up", "the target is full", 1], ["away", "the target is away", 1],
    ["cut", "what came back is not what was sent", 1], ["changed", "what came back is not what was sent", 1],
    ["public-list", "the target is not private", 0], ["public-copies", "the target is not private", 1], ["moved", "the target is not private", 0],
  ] as const)("is red when the target is: %s", async (fault, message, asked) => {
    target.setFault(fault);
    const r = await run(["put", copy(0, undefined, fault === "full-hangs-up" ? 20_000_000 : undefined).file]);
    expect(r.status).toBe(1);
    expect(r.err).toContain(message);
    expect(r.out).toBe("");
    // An open or moved target gets nothing at all.
    if (asked === 0) expect(target.state.requests.filter((q) => q.startsWith("PUT"))).toEqual([]);
  }, 30_000);

  it("tries again after a broken line and ends green", async () => {
    target.setFault("away-once");
    const c = copy();
    expect((await run(["put", c.file])).status).toBe(0);
    expect(target.state.requests.filter((q) => q.startsWith("PUT"))).toHaveLength(2);
  });

  it("a locked bucket whose answer was lost: what lies there decides", async () => {
    target.setFault("locked-answer-lost");
    const c = copy();
    const r = await run(["put", c.file]);
    expect(r.err).toBe("");
    expect(r.status).toBe(0);
    expect(target.copies.get(`site/${c.name}`)?.body.equals(c.body)).toBe(true);
  });

  it("sends nothing when an earlier copy is open to everybody, although the list is closed", async () => {
    expect((await run(["put", copy(1).file])).status).toBe(0);
    target.setFault("public-copies");
    const r = await run(["put", copy().file]);
    expect(r.status).toBe(1);
    expect(r.err).toContain("the target is not private");
    expect(target.copies.size).toBe(1);
  });

  it("is red with a wrong access, and never overwrites a copy", async () => {
    const c = copy();
    const wrong = await run(["put", c.file], { YULA_BACKUP_TARGET_SECRET: "pretend-other" });
    expect(wrong.status).toBe(1);
    expect(wrong.err).toContain("refused (answer 403");
    expect(target.copies.size).toBe(0);
    expect((await run(["put", c.file])).status).toBe(0);
    const again = await run(["put", c.file]);
    expect(again.status).toBe(1);
    expect(again.err).toContain("nothing is overwritten");
  });

  it("refuses with exit 2, before any request: plain data, an unfinished copy, a private key, a plain or odd address", async () => {
    const c = copy();
    const partial = `${c.file}.partial`;
    writeFileSync(partial, c.body);
    const cases: [string[], Record<string, string>, string[]?][] = [
      [["put", copy(0, "PGDMP plain dump of data").file], {}],
      [["put", partial], {}],
      [["put", path.join(dir, "missing", c.name)], {}],
      [["put", c.file], { ANYTHING: `x AGE-SECRET-KEY-${"1"}ABC` }],
      [["put", c.file], { YULA_BACKUP_TARGET_SECRET: "" }],
      [["put", c.file], {}, []], // http without the test flag
      ...["http://storage.example.com/copies", "https://u:p@storage.example.com/copies", "https://storage.example.com/", "https://storage.example.com/copies?x=1", "nothing"]
        .map((url): [string[], Record<string, string>] => [["put", c.file], { YULA_BACKUP_TARGET_URL: url }]),
      [["put"], {}], [["remove", c.name], {}],
    ];
    for (const [args, env, flag] of cases) {
      const r = await run(args, env, flag);
      expect(r.status, JSON.stringify([args, Object.keys(env)])).toBe(2);
      expect(r.err).not.toContain("AGE-SECRET-KEY");
    }
    expect(target.state.requests).toEqual([]);
  }, 30_000);
});

describe("newest", () => {
  it("finds the newest copy over several pages and ignores foreign files", async () => {
    target.state.pageSize = 2;
    for (const h of [30, 6, 54, 18, 42]) target.copies.set(`site/yula-backup-${stamp(h)}-9.dump.age`, { body: Buffer.from("x") });
    target.copies.set("site/yula-backup-notes.txt", { body: Buffer.from("x") });
    const r = await run(["newest"]);
    expect(r.status).toBe(0);
    expect(r.out).toMatch(/age_hours=6\.0/);
  });

  it("is red when the newest copy is older than 20 hours, empty, dated ahead, or when there is none", async () => {
    expect((await run(["newest"])).err).toContain("there is no copy");
    for (const [hours, body, message] of [[21, "x", "older than 20 hours"], [1, "", "is empty"], [-5, "x", "in the future"]] as const) {
      target.copies.clear();
      target.copies.set(`site/yula-backup-${stamp(hours)}-9.dump.age`, { body: Buffer.from(body) });
      const r = await run(["newest"]);
      expect(r.status).toBe(1);
      expect(r.err).toContain(message);
    }
  });
});

describe("newest --keep-days", () => {
  it("is red when a copy is still there a day after its time, green before", async () => {
    const put = (hours: number) => target.copies.set(`site/yula-backup-${stamp(hours)}-9.dump.age`, { body: Buffer.from("x") });
    put(1);
    put(7 * 24 + 20);
    expect((await run(["newest", "--keep-days", "7"])).status).toBe(0);
    put(8 * 24 + 1);
    const late = await run(["newest", "--keep-days", "7"]);
    expect(late.status).toBe(1);
    expect(late.err).toContain("1 copies are older than 7 days");
    expect((await run(["newest"])).status).toBe(0);
    expect((await run(["newest", "--keep-days", "x"])).status).toBe(2);
  });
});

describe("get", () => {
  it("fetches the newest copy, compares its hash and leaves only the finished file", async () => {
    const [old, last] = [copy(12), copy(0)];
    for (const c of [last, old]) expect((await run(["put", c.file])).status).toBe(0);
    const to = fetched();
    const r = await run(["get", "newest", to, "--sha256", last.sha256]);
    expect(r.status).toBe(0);
    expect(readdirSync(to)).toEqual([last.name]);
    expect(readFileSync(path.join(to, last.name)).equals(last.body)).toBe(true);
    expect((await run(["get", old.name, to])).out).toContain("the note at the target");
  });

  it.each(["cut", "changed", "away", "no-note"] as const)("is red and leaves no file when the copy is: %s", async (fault) => {
    const c = copy();
    await run(["put", c.file]);
    target.setFault(fault);
    const to = fetched();
    const r = await run(["get", c.name, to]);
    expect(r.status).toBe(1);
    expect(readdirSync(to)).toEqual([]);
  }, 20_000); // "away" waits 2 and 3 seconds between its three tries

  it("notices a copy that was replaced together with its note, by the hash from the job's log", async () => {
    const [mine, other] = [copy(), copy()];
    await run(["put", mine.file]);
    target.copies.set(`site/${mine.name}`, { body: other.body, note: other.sha256 });
    const to = fetched();
    const r = await run(["get", mine.name, to, "--sha256", mine.sha256]);
    expect(r.status).toBe(1);
    expect(r.err).toContain("its hash is different");
    expect(readdirSync(to)).toEqual([]);
  });

  it("refuses a place inside the repository and a foreign name", async () => {
    expect((await run(["get", "newest", path.join(ROOT, "docs")])).status).toBe(2);
    expect((await run(["get", "../../x", dir])).status).toBe(2);
  });
});
