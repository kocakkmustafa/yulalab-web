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
/** A copy that lies at the target as `put` leaves it: with the note that it was read back whole. */
const stored = (hoursAgo: number, body = "x") => {
  const key = `site/yula-backup-${stamp(hoursAgo)}-9.dump.age`;
  target.copies.set(key, { body: Buffer.from(body) });
  target.copies.set(`${key}.ok`, { body: Buffer.from("note") });
  return key;
};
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
    expect(r.out).toContain(`stored and read back: ${c.name}\nsha256=${c.sha256}`);
    expect(target.copies.get(`site/${c.name}`)?.body.equals(c.body)).toBe(true);
    expect(target.state.requests).toEqual(["GET (list) without access", "GET (list)", `HEAD site/${c.name}`, `PUT site/${c.name}`, `GET site/${c.name}`, `GET site/${c.name} without access`, `PUT site/${c.name}.ok`]);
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
    expect(target.state.requests.filter((q) => q.startsWith("PUT"))).toEqual([`PUT site/${c.name}`, `PUT site/${c.name}`, `PUT site/${c.name}.ok`]);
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
    const earlier = copy(1);
    expect((await run(["put", earlier.file])).status).toBe(0);
    target.setFault("public-copies");
    const r = await run(["put", copy().file]);
    expect(r.status).toBe(1);
    expect(r.err).toContain("the target is not private");
    expect([...target.copies.keys()]).toEqual([`site/${earlier.name}`, `site/${earlier.name}.ok`]);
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
    for (const h of [30, 6, 54, 18, 42]) stored(h);
    target.copies.set("site/yula-backup-notes.txt", { body: Buffer.from("x") });
    const r = await run(["newest"]);
    expect(r.status).toBe(0);
    expect(r.out).toMatch(/age_hours=6\.0/);
  });

  it("is red when the newest copy is older than 20 hours, empty, dated ahead, or when there is none", async () => {
    expect((await run(["newest"])).err).toContain("there is no copy");
    for (const [hours, body, message] of [[21, "x", "older than 20 hours"], [1, "", "is empty"], [-5, "x", "in the future"]] as const) {
      target.copies.clear();
      stored(hours, body);
      const r = await run(["newest"]);
      expect(r.status).toBe(1);
      expect(r.err).toContain(message);
    }
  });
});

describe("what a public log may show", () => {
  it("neither a size nor a number of copies, good or red", async () => {
    const seen: string[] = [];
    for (const size of [1_000, 700_000]) {
      target.copies.clear();
      for (let i = 0; i < size / 100_000; i++) target.copies.delete(`${stored(8 * 24 + 1 + i)}.ok`); // too old, and never read back whole
      const c = copy(0, undefined, size);
      const sent = await run(["put", c.file]);
      const all = [sent, await run(["newest", "--keep-days", "7"]), await run(["newest", "--max-total-mb", "0"])];
      expect(all.map((r) => r.status)).toEqual([0, 1, 1]);
      seen.push(all.map((r) => r.out + r.err).join("").replaceAll(c.name, "<name>").replaceAll(c.sha256, "<hash>").replace(/age_hours=0\.0\d/g, "<age>"));
    }
    expect(seen[1]).toBe(seen[0]);
    expect(seen[0]).toContain("at least one copy is older than 7 days");
    expect(seen[0]).toContain("at least one copy was never read back whole");
  }, 30_000);
});

describe("a copy that was not read back whole does not count", () => {
  it.each(["cut", "changed"] as const)("the read-back was %s: the older good copy stays the newest", async (fault) => {
    const good = copy(3);
    expect((await run(["put", good.file])).status).toBe(0);
    target.setFault(fault);
    const bad = copy(0);
    expect((await run(["put", bad.file])).status).toBe(1);
    target.setFault("");
    expect(target.copies.has(`site/${bad.name}`)).toBe(true); // it lies there: this access must not delete
    const r = await run(["newest"]);
    expect(r.status).toBe(0);
    expect(r.out).toContain(`newest copy: ${good.name}\n`);
    expect(r.out).toContain("at least one copy was never read back whole and does not count");
    const to = fetched();
    const got = await run(["get", "newest", to]);
    expect(got.status).toBe(0);
    expect(got.out).toContain(`never read back whole: ${bad.name}\n`);
    expect(readdirSync(to)).toEqual([good.name]);
  });

  it("only such copies: red, for the watch and for a restore", async () => {
    target.copies.set(`site/yula-backup-${stamp(1)}-9.dump.age`, { body: Buffer.from("x") });
    for (const args of [["newest"], ["get", "newest", fetched()]]) {
      const r = await run(args);
      expect(r.status).toBe(1);
      expect(r.err).toContain("there is no copy at the target that was read back whole");
    }
  });

  it("the answer to the note is lost and the bucket is locked: green, the note is there", async () => {
    target.setFault("locked-note-lost");
    const c = copy();
    const r = await run(["put", c.file]);
    expect(r.err).toBe("");
    expect(r.status).toBe(0);
    expect(target.copies.has(`site/${c.name}.ok`)).toBe(true);
  });
});

describe("the removal rule and the free amount", () => {
  it("copying has stopped: the message says that the rule will take the last copy too", async () => {
    stored(30);
    const r = await run(["newest", "--keep-days", "7"]);
    expect(r.status).toBe(1);
    expect(r.err).toContain("older than 20 hours");
    expect(r.err).toContain("the last copy is removed 7 days after it was made: switch the removal rule off");
  });

  it("the runbook says so where the rule is set, and limits the rule to the folder of the copies", () => {
    const line = readFileSync(path.join(ROOT, "docs/operations/backup-restore.md"), "utf8").split("\n").filter((l) => l.startsWith("- **Deleting.**"));
    expect(line).toHaveLength(1);
    expect(line[0]).toContain("also takes the last good copy");
    expect(line[0]).toContain("only to the folder of the copies");
  });

  it("is red when everything together is larger than the allowed amount", async () => {
    stored(1, "x".repeat(600_000));
    stored(2, "x".repeat(600_000));
    expect((await run(["newest", "--max-total-mb", "2"])).status).toBe(0);
    const r = await run(["newest", "--max-total-mb", "1"]);
    expect(r.status).toBe(1);
    expect(r.err).toContain("more than 1 MB");
    expect((await run(["newest", "--max-total-mb", "x"])).status).toBe(2);
  });
});

describe("newest --keep-days", () => {
  it("is red when a copy is still there a day after its time, green before", async () => {
    stored(1);
    stored(7 * 24 + 20);
    expect((await run(["newest", "--keep-days", "7"])).status).toBe(0);
    stored(8 * 24 + 1);
    const late = await run(["newest", "--keep-days", "7"]);
    expect(late.status).toBe(1);
    expect(late.err).toContain("at least one copy is older than 7 days");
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
