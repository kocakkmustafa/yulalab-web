#!/usr/bin/env node
/**
 * YL-055: the whole way of a copy with REAL tools and made-up data: pg_dump, age, a throwaway PostgreSQL, a pretended
 * private target on 127.0.0.1 and a throwaway key. Nothing real is reached. Runs on GitHub (backup-proof.yml) and by hand:
 *
 *   node scripts/backup/proof.mjs [--rows <n>]        needs PostgreSQL 17 or later, age, openssl, curl, perl, lsof
 *
 * The machine that copies ("copier") has its own directory as HOME and TMPDIR; the key lives in another one.
 * One line per check, exit 1 when one fails. The server is stopped and everything deleted at the end.
 */
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ACCESS, startPretendTarget } from "../../tests/helpers/pretend-target.ts";
import { BACKUP_ROLE, ROLES, cleanEnv, makeCertificate, must, startCluster } from "./throwaway-cluster.mjs";

const HERE = import.meta.dirname;
const SCHEMA = "site";
const MARK = "ada.marker@example.test";
const rows = Number(process.argv[process.argv.indexOf("--rows") + 1]) || 3000;
const work = mkdtempSync(path.join(tmpdir(), "yula-proof-"));
const at = (...parts) => path.join(work, ...parts);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
let count = 0;

async function check(name, run) {
  const start = Date.now();
  try {
    const detail = await run();
    console.log(`ok    ${name}${detail ? ` · ${detail}` : ""} (${((Date.now() - start) / 1000).toFixed(1)} s)`);
  } catch (error) {
    failed++;
    console.log(`FAIL  ${name} · ${error.message}`);
  }
  count++;
}
function want(condition, message) {
  if (!condition) throw new Error(message);
}

/** Starts a program without blocking: the pretended target lives in this process. */
function start(command, args, env, options = {}) {
  const child = spawn(command, args, { env, ...options });
  const result = { out: "", err: "", child };
  child.stdout.on("data", (d) => (result.out += d));
  child.stderr.on("data", (d) => (result.err += d));
  result.done = new Promise((resolve) => child.on("close", (status, signal) => resolve(Object.assign(result, { status, signal }))));
  return result;
}

const files = (dir) => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name));
/** Files with readable data: a value, a table definition or the head of a dump. */
const plain = (dir) => files(dir).filter((f) => {
  const bytes = readFileSync(f);
  return [MARK, "PGDMP", "CREATE TABLE", "AGE-SECRET-KEY-"].some((text) => bytes.includes(text));
});

const target = await startPretendTarget();
let cluster, second;
try {
  for (const d of ["copier", "copier/tmp", "keys", "restore", "bin", "hold"]) mkdirSync(at(d), { mode: 0o700 });
  cluster = await startCluster(at("server"));
  const publicKey = (name) => {
    must("age-keygen", ["-o", at("keys", name)], { stdio: ["ignore", "ignore", "ignore"] });
    return must("age-keygen", ["-y", at("keys", name)]).trim();
  };
  const [recipient] = [publicKey("right"), publicKey("wrong")];
  cluster.site("proof_src", SCHEMA);
  cluster.sql("postgres", "CREATE DATABASE proof_new TEMPLATE proof_src"); // migrated, nobody has been there yet
  const addPeople = (n) => cluster.sql("proof_src", `INSERT INTO ${SCHEMA}.leads (name, email, intent, message, locale, dedupe_key)
    SELECT 'Ada', '${MARK}', 'studio', (SELECT string_agg(md5(random()::text || g || i), '') FROM generate_series(1, 25) i), 'tr', md5(random()::text || g) || md5(g::text) FROM generate_series(1, ${n}) g`);
  addPeople(rows);
  // A row in every table: an empty one would be restored green even when a value in it could not be.
  cluster.sql("proof_src", `SET search_path = ${SCHEMA};
    INSERT INTO lead_consents (lead_id, notice_version, lawful_basis) SELECT id, '2026-12-22', 'consent' FROM leads LIMIT 5;
    INSERT INTO attributions (event_version, session_id_hash, event_name, locale, page_path) VALUES (1, repeat('a', 64), 'home_view', 'tr', '/tr');
    INSERT INTO data_requests (email, request_type, verification_state) VALUES ('${MARK}', 'access', 'verified');
    INSERT INTO event_outbox (event_type, aggregate_id, payload_json, purge_at) VALUES ('lead_receipt', gen_random_uuid(), '{"line": "a\\nb\\\\."}', now() + interval '1 day');
    INSERT INTO request_gate_buckets (key, scope, window_start, hits, expires_at) VALUES (repeat('b', 64), 'proof', now(), 1, now() + interval '1 hour');
    INSERT INTO request_gate_salts (day, salt) VALUES (current_date, decode(repeat('0f', 32), 'hex'));
    INSERT INTO mail_quota_hours (hour, verification, staff) VALUES (date_trunc('hour', now(), 'UTC'), 1, 1);
    INSERT INTO field_speed_counts (week, device, page, metric, value, hits) VALUES (date_trunc('week', current_date)::date, 'phone', 'home', 'lcp', 1200, 1);
    INSERT INTO data_request_completion_key (proof_sha256, expires_at) VALUES (repeat('c', 64), now() + interval '1 day');
    INSERT INTO data_request_proofs (request_number, closed_on, result) VALUES (gen_random_uuid(), (now() AT TIME ZONE 'UTC')::date, 'fulfilled');
    INSERT INTO visit_day_places (day, place, stored, full_at) VALUES ('2026-01-05', 1, 3, '2026-01-05 12:00+00');
    INSERT INTO mail_drain_lease (name) VALUES ('mail-drain') ON CONFLICT DO NOTHING;`);
  const empty = cluster.contents("proof_src", SCHEMA).filter((line) => line.split("|")[1] === "0");
  want(!empty.length, `a table without a row proves nothing: ${empty.join(", ")}`);
  // Something of somebody else in the same database, which the narrow login may not read.
  cluster.sql("proof_src", "CREATE SCHEMA neighbour; CREATE TABLE neighbour.secrets (x int)");
  console.log(`${cluster.version} · age ${must("age", ["--version"]).trim()} · ${rows} people · ${process.platform}`);

  const source = cluster.url("proof_src", BACKUP_ROLE);
  const copier = (extra = {}) => ({ ...cleanEnv(), HOME: at("copier"), TMPDIR: at("copier/tmp"), ...extra });
  const copyEnv = (extra = {}) => copier({ YULA_BACKUP_DATABASE_URL: source, YULA_BACKUP_AGE_RECIPIENT: recipient, YULA_BACKUP_SCHEMA: SCHEMA, ...extra });
  let outs = 0;
  const newOut = () => { const d = at("copier", `out${++outs}`); mkdirSync(d); return d; };
  const copy = (out, extra) => start("bash", [path.join(HERE, "pg-backup.sh"), out], copyEnv(extra)).done;
  const store = (...args) => start(process.execPath, [path.join(HERE, "private-target.mjs"), ...args, "--throwaway-target"], copier(target.env)).done;
  /** What the timed job does: copy, send, read back. */
  async function job() {
    const made = await copy(newOut());
    want(made.status === 0, `copy: ${made.err}`);
    const [, file, sha256] = /^file=(.*)\nsha256=(.*)$/m.exec(made.out);
    const sent = await store("put", file);
    want(sent.status === 0 && sent.out.includes(`sha256=${sha256}`), `store: ${sent.err}`);
    return { file, sha256, name: path.basename(file), people: Number(cluster.sql("proof_src", `SELECT count(*) FROM ${SCHEMA}.leads`)) };
  }
  let drills = 0;
  async function restore(file, key = "right", from = source, schema = SCHEMA) {
    const db = `yula_restore_drill_${++drills}`;
    cluster.sql("postgres", `CREATE DATABASE ${db}`);
    const result = at("restore", `${db}.json`);
    const run = await start("bash", [path.join(HERE, "restore-drill.sh"), file, at("keys", key), result], cleanEnv({
      ...(from ? { YULA_BACKUP_DATABASE_URL: from } : {}), YULA_RESTORE_DRILL_URL: cluster.url(db), YULA_BACKUP_SCHEMA: schema })).done;
    return { ...run, db, result: existsSync(result) ? JSON.parse(readFileSync(result, "utf8")) : null };
  }
  async function fetchBack(name, sha256) {
    const dir = mkdtempSync(at("restore", "get-"));
    const got = await store("get", name, dir, "--sha256", sha256);
    want(got.status === 0, `fetch: ${got.err}`);
    return path.join(dir, name);
  }

  let first;
  await check("first copy: whole, encrypted, at the private target, read back, restored with the key; every value equal", async () => {
    first = await job();
    want(readFileSync(first.file).subarray(0, 21).toString() === "age-encryption.org/v1" && (statSync(first.file).mode & 0o777) === 0o600, "not an age file of mode 600");
    const back = await restore(await fetchBack(first.name, first.sha256));
    want(back.status === 0 && back.result.all_tables_match, `restore: ${back.status} ${back.err}`);
    const [a, b] = [cluster.contents("proof_src", SCHEMA), cluster.contents(back.db, SCHEMA)];
    want(a.length >= 9 && a.join("\n") === b.join("\n"), "the restored values differ");
    const [was, is] = [cluster.definitions("proof_src", SCHEMA), cluster.definitions(back.db, SCHEMA)];
    want(was === is && was.includes("rule|") && was.includes("trigger|") && was.includes("function|"), "row rules, triggers, functions or views differ");
    want(cluster.sql(back.db, "SELECT count(*) FROM pg_namespace WHERE nspname = 'neighbour'") === "0", "the other schema came along");
    return `${a.length} tables, ${statSync(first.file).size} bytes`;
  });

  await check("timed copies (a timer of 3 seconds for 6 hours): each holds the state of its own time", async () => {
    const made = [];
    for (let due = Date.now(), i = 0; i < 3; i++, due += 3000) {
      await sleep(Math.max(0, due - Date.now()));
      addPeople(7);
      made.push(await job());
    }
    for (const [i, one] of made.entries()) {
      const back = await restore(await fetchBack(one.name, one.sha256));
      // Only the last one equals the source of now; the older ones must differ from it.
      want(back.status === (i === 2 ? 0 : 3), `copy ${i + 1}: ${back.status} ${back.err}`);
      want(Number(cluster.sql(back.db, `SELECT count(*) FROM ${SCHEMA}.leads`)) === one.people && one.people === rows + 7 * (i + 1), `copy ${i + 1}: wrong number of people`);
    }
    const last = await store("newest", "--max-age-hours", "1");
    want(last.status === 0 && last.out.includes(made[2].name), "newest is not the last one");
    return made.map((m) => m.people).join(", ");
  });

  await check("a restore without any source: compared with the rows inside the copy; a used drill database and a missing role are named", async () => {
    const copyFile = await fetchBack(first.name, first.sha256);
    const back = await restore(copyFile, "right", "");
    want(back.status === 0 && back.result.compared_with === "copy" && back.result.tables_checked >= 9, `${back.status} ${back.err}`);
    want(back.result.tables.find((t) => t.table === `${SCHEMA}.leads`).source_rows === first.people, "wrong number of people");
    const again = await start("bash", [path.join(HERE, "restore-drill.sh"), copyFile, at("keys", "right"), at("restore", "again.json")], cleanEnv({ YULA_RESTORE_DRILL_URL: cluster.url(back.db) })).done;
    want(again.status === 1 && again.err.includes("not empty"), `second use: ${again.status} ${again.err}`);
    second = await startCluster(at("second"));
    second.sql("postgres", "CREATE DATABASE yula_restore_drill_x");
    const bare = await start("bash", [path.join(HERE, "restore-drill.sh"), copyFile, at("keys", "right"), at("restore", "bare.json")], cleanEnv({ YULA_RESTORE_DRILL_URL: second.url("yula_restore_drill_x") })).done;
    want(bare.status === 1 && bare.err.includes("a-role-of-the-copy-is-missing-here"), `without roles: ${bare.status} ${bare.err}`);
  });

  await check("the database is lost: a copy becomes the new one on a second server, by an admin who is no superuser; values, rules and rights equal", async () => {
    const copyFile = await fetchBack(first.name, first.sha256);
    second.sql("postgres", "CREATE ROLE provider_admin LOGIN CREATEROLE CREATEDB BYPASSRLS");
    second.sql("postgres", "CREATE DATABASE new_live OWNER provider_admin");
    const root = path.join(HERE, "../..");
    const address = second.url("new_live", "provider_admin");
    const vars = Object.entries({ schema: SCHEMA, ...ROLES, backup_role: BACKUP_ROLE }).map(([k, v]) => `--set=${k}=${v}`);
    const psql = (file, more = []) => must("psql", [address, "--no-psqlrc", "-q", "-A", "-t", ...vars, ...more, "--file", path.join(root, file)], { cwd: root });
    psql("db/operations/prepare-empty-target.sql");
    psql("scripts/backup/lost-database-before.sql");
    const began = Date.now();
    must("bash", ["-c", 'set -o pipefail; age -d -i "$1" "$2" | pg_restore --exit-on-error --dbname="$3"', "-", at("keys", "right"), copyFile, address]);
    const seconds = (Date.now() - began) / 1000;
    psql("scripts/backup/lost-database-after.sql");
    psql("db/operations/access-desk.sql"); // its row rules came with the copy, its login does not
    // RED lines end with an error, so a green end is the proof. The superuser of the throwaway server is the only extra power.
    psql("db/operations/read-effective-rights.sql", ["--set=admin_role=provider_admin", "--set=known=proof_admin=superuser bypassrls replication"]);
    const inside = must("bash", [path.join(HERE, "copy-counts.sh"), copyFile, at("keys", "right")]);
    const there = must("psql", [second.url("new_live", BACKUP_ROLE), "--no-psqlrc", "-q", "-A", "-t", `--set=schema=${SCHEMA}`, "--file", path.join(HERE, "table-counts.sql")]);
    want(inside.trim() === there.trim().split("\n").sort().join("\n"), "the counts differ");
    want(second.definitions("new_live", SCHEMA) === cluster.definitions("proof_src", SCHEMA), "row rules, triggers, functions or views differ");
    return `restore ${seconds.toFixed(1)} s`;
  });

  await check("no readable data on the copier's disk, and no private key there", async () => {
    want(plain(at("copier")).length === 0, plain(at("copier")).join(", "));
    // The search itself must be able to find something.
    const seen = at("copier/tmp/control.dump");
    must("pg_dump", ["--format=custom", `--schema=${SCHEMA}`, "-f", seen, cluster.url("proof_src")]);
    want(plain(at("copier")).length === 1, "the search does not find a plain dump");
    rmSync(seen);
    want(plain(at("keys")).length === 2, "the search does not find a key");
  });

  // An age that stops in the middle of the copy until it may go on.
  const realAge = must("bash", ["-c", "command -v age"]).trim();
  writeFileSync(at("bin/age"), `#!/usr/bin/env bash
ulimit -c > "${at("hold/core")}"
perl -e '$|=1; binmode STDIN; binmode STDOUT; my $n=0; while (sysread(STDIN, my $b, 65536)) { print $b; $n+=length $b; if ($n > 700000 && !$h++) { open F, ">", "${at("hold/now")}"; close F; select(undef,undef,undef,0.05) until -e "${at("hold/go")}" } }' | "${realAge}" "$@"
`);
  chmodSync(at("bin/age"), 0o755);
  async function held() {
    for (const f of ["now", "go", "core"]) rmSync(at("hold", f), { force: true });
    const out = newOut();
    const run = start("bash", [path.join(HERE, "pg-backup.sh"), out], copyEnv({ PATH: `${at("bin")}:${cleanEnv().PATH}` }), { detached: true });
    for (let i = 0; !existsSync(at("hold/now")); i++) {
      want(i < 1200 && run.child.exitCode === null, `the copy did not reach the middle: ${run.err}`);
      await sleep(50);
    }
    await sleep(200);
    return { run, out, group: -run.child.pid };
  }

  await check("in the middle of a copy: only the encrypted file is open for writing, nothing readable, no memory image", async () => {
    const { run, out } = await held();
    const open = spawnSync("lsof", ["-n", "-P", "-g", String(run.child.pid), "-F", "ftan"], { encoding: "utf8" }).stdout;
    let access = "";
    let type = "";
    const written = new Set();
    for (const line of open.split("\n")) {
      if (line[0] === "f") access = type = "";
      if (line[0] === "a") access = line.slice(1);
      if (line[0] === "t") type = line.slice(1);
      if (line[0] === "n" && type === "REG" && /[wu]/.test(access)) written.add(line.slice(1));
    }
    const leaks = plain(at("copier"));
    writeFileSync(at("hold/go"), "");
    const end = await run.done;
    want(written.size === 1 && [...written][0].endsWith(".dump.age.partial"), `open for writing: ${[...written].join(", ") || "nothing seen"}`);
    want(leaks.length === 0, leaks.join(", "));
    want(readFileSync(at("hold/core"), "utf8").trim() === "0", "memory images are allowed");
    // Linux hands the image to a program in spite of the limit when the pattern begins with a pipe.
    if (process.platform === "linux") want(!readFileSync("/proc/sys/kernel/core_pattern", "utf8").startsWith("|"), "memory images go to a program");
    want(end.status === 0 && readdirSync(out).length === 1, `the copy did not finish: ${end.err}`);
  });

  for (const [name, hit] of [
    ["kill -9 of everything", ({ group }) => process.kill(group, "SIGKILL")],
    ["kill -9 of the script alone", ({ run }) => run.child.kill("SIGKILL")],
    ["a crash of pg_dump", ({ run }) => {
      const lines = must("ps", ["-A", "-o", "pid=,pgid=,comm="]).split("\n").map((l) => l.trim().split(/\s+/));
      const dump = lines.find(([, pgid, comm]) => Number(pgid) === run.child.pid && comm.endsWith("pg_dump"));
      want(dump, "pg_dump not found");
      process.kill(Number(dump[0]), "SIGABRT");
    }],
    ["a polite stop", ({ group }) => process.kill(group, "SIGTERM")],
  ]) {
    await check(`${name} in the middle: red, nothing readable, no finished copy`, async () => {
      const one = await held();
      hit(one);
      writeFileSync(at("hold/go"), "");
      const end = await one.run.done;
      await sleep(500);
      want(end.status !== 0, "it ended green");
      const left = readdirSync(one.out);
      want(plain(at("copier")).length === 0, plain(at("copier")).join(", "));
      if (name.startsWith("kill -9")) want(left.every((f) => f.endsWith(".partial")), `left: ${left}`);
      else want(left.length === 0, `left: ${left}`);
      for (const f of left) want((await store("put", path.join(one.out, f))).status === 2, "an unfinished copy was sent");
      return left.length ? "an encrypted piece stays" : "nothing stays";
    });
  }

  await check("a full disk where the copy is made: red, nothing left", async () => {
    const out = newOut();
    const run = await start("bash", ["-c", `ulimit -f 200; exec bash "${path.join(HERE, "pg-backup.sh")}" "${out}"`], copyEnv()).done;
    want(run.status !== 0 && readdirSync(out).length === 0, `status ${run.status}, left ${readdirSync(out)}`);
  });

  const bytes = readFileSync(first.file);
  const damaged = Buffer.from(bytes);
  damaged[Math.floor(bytes.length / 2)] ^= 1;
  for (const [name, body, key] of [
    ["wrong key", bytes, "wrong"], ["file cut in the middle", bytes.subarray(0, Math.floor(bytes.length * 0.6)), "right"],
    ["file cut by its last 10 bytes", bytes.subarray(0, -10), "right"], ["one changed bit", damaged, "right"],
  ]) {
    await check(`restore with ${name}: red, no result`, async () => {
      const file = at("restore", `${name.replaceAll(" ", "-")}.age`);
      writeFileSync(file, body);
      const back = await restore(file, key);
      want(back.status !== 0 && back.result === null && back.err.includes("age:"), `status ${back.status}: ${back.err}`);
      want(!back.err.includes(MARK), "the message holds data");
    });
  }

  for (const [fault, message] of [["full", "the target is full"], ["away", "the target is away"], ["cut", "not what was sent"], ["changed", "not what was sent"], ["public-list", "not private"]]) {
    await check(`target ${fault}: red, and the earlier copies stay readable`, async () => {
      const made = await copy(newOut());
      const before = new Set(target.copies.keys());
      target.setFault(fault);
      const sent = await store("put", /^file=(.*)$/m.exec(made.out)[1]);
      target.setFault("");
      want(sent.status === 1 && sent.err.includes(message), `status ${sent.status}: ${sent.err}`);
      const last = await store("newest", "--max-age-hours", "1");
      want(last.status === 0 && !last.out.includes(path.basename(/^file=(.*)$/m.exec(made.out)[1])), "a copy that failed its check counts as the newest");
      for (const k of target.copies.keys()) if (!before.has(k)) target.copies.delete(k);
      await fetchBack(first.name, first.sha256);
      return sent.err.trim();
    });
  }

  await check("without the choice of a schema the narrow login stops at the neighbour's table; an empty or unknown schema is red", async () => {
    const all = await copy(newOut(), { YULA_BACKUP_SCHEMA: "" });
    want(all.status === 1 && all.err.includes("permission-denied"), `whole database: ${all.status} ${all.err}`);
    cluster.sql("proof_src", "CREATE SCHEMA nothing_here");
    for (const s of ["nothing_here", "not_there"]) want((await copy(newOut(), { YULA_BACKUP_SCHEMA: s })).status === 1, s);
    want(readdirSync(at("copier", `out${outs}`)).length === 0, "a file was left");
  });

  await check("a new, migrated database without a visitor is red; one row makes it green", async () => {
    const url = cluster.url("proof_new", BACKUP_ROLE);
    cluster.sql("proof_new", `INSERT INTO ${SCHEMA}.data_request_completion_key (proof_sha256, expires_at) VALUES (repeat('c', 64), now() + interval '1 day')`); // set-up, no visitor
    const none = await copy(newOut(), { YULA_BACKUP_DATABASE_URL: url });
    want(none.status === 1 && none.err.includes("not one row") && readdirSync(at("copier", `out${outs}`)).length === 0, `empty: ${none.status} ${none.err}`);
    cluster.sql("proof_new", `INSERT INTO ${SCHEMA}.attributions (event_version, session_id_hash, event_name, locale, page_path) VALUES (1, repeat('a', 64), 'home_view', 'tr', '/tr')`);
    const one = await copy(newOut(), { YULA_BACKUP_DATABASE_URL: url });
    want(one.status === 0, `one row: ${one.err}`);
  });

  await check("a copy of the schema public alone, and one of a whole database, are restored too", async () => {
    cluster.sql("postgres", "CREATE DATABASE proof_public");
    cluster.sql("proof_public", "CREATE TABLE public.t (x int); INSERT INTO t SELECT generate_series(1, 5); CREATE SCHEMA beside; CREATE TABLE beside.u (x int)");
    const url = cluster.url("proof_public");
    for (const [schema, tables] of [["public", 1], ["", 2]]) {
      const made = await copy(newOut(), { YULA_BACKUP_DATABASE_URL: url, YULA_BACKUP_SCHEMA: schema });
      const back = await restore(/^file=(.*)$/m.exec(made.out)[1], "right", url, schema);
      want(back.status === 0 && back.result.tables_checked === tables, `${schema || "whole"}: ${back.status} ${back.err}`);
    }
  });

  await check("certificate of the database: right list green; other list and the system's list red", async () => {
    const other = makeCertificate(work, "other").cert;
    const withList = (list) => copy(newOut(), { YULA_BACKUP_DATABASE_URL: `${source}?sslmode=verify-full&sslrootcert=${list}` });
    const good = await withList(cluster.tls.cert);
    want(good.status === 0, `right list: ${good.err}`);
    for (const list of [other, "system"]) {
      const bad = await withList(list);
      want(bad.status === 1 && bad.err.includes("certificate-or-tls"), `${list}: ${bad.status} ${bad.err}`);
    }
  });

  await check("the pretended target accepts curl's signature too, so both sides follow the protocol and not only each other", async () => {
    const ask = async (secret) => (await start("curl", ["-s", "-o", "/dev/null", "-w", "%{http_code}", "--aws-sigv4", `aws:amz:${ACCESS.region}:s3`,
      "--user", `${ACCESS.keyId}:${secret}`, `${target.origin}/${ACCESS.bucket}/site/${first.name}`], cleanEnv()).done).out;
    want((await ask(ACCESS.secret)) === "200" && (await ask("other")) === "403", "curl got another answer");
  });
} catch (error) {
  failed++;
  console.log(`FAIL  set-up · ${error.message}`);
} finally {
  cluster?.stop();
  second?.stop();
  await target.close();
  rmSync(work, { recursive: true, force: true });
}
console.log(failed ? `${failed} of ${count} checks FAILED` : `all ${count} checks green`);
process.exitCode = failed ? 1 : 0;
