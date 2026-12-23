#!/usr/bin/env node
/**
 * YL-055: the private place where the encrypted copies lie (any storage that speaks the S3 protocol).
 *
 *   node scripts/backup/private-target.mjs put <yula-backup-...dump.age>      send, fetch back whole, compare
 *   node scripts/backup/private-target.mjs newest [--max-age-hours <n>] [--keep-days <n>] [--max-total-mb <n>]   name and age of the newest copy (default 20);
 *                               with --keep-days also red when a copy is still there that the provider's rule should have removed,
 *                               with --max-total-mb when everything together is larger
 *   node scripts/backup/private-target.mjs get <name|newest> <dir> [--sha256 <hex>]   fetch one copy for a restore
 *
 * Inputs (names only, the values come from the caller's environment):
 *   YULA_BACKUP_TARGET_URL      https://<host>/<bucket>[/<folder>]
 *   YULA_BACKUP_TARGET_REGION   region name of the provider (default "auto")
 *   YULA_BACKUP_TARGET_KEY_ID, YULA_BACKUP_TARGET_SECRET   an access for this bucket only, read and write; no delete,
 *                               or a lock on the bucket that refuses it
 *
 * After a good read-back `put` leaves a small note beside the copy, `<name>.ok`. A copy without it was cut, changed or never
 * checked: this tool must not delete it, but `newest` and `get newest` do not count it.
 *
 * Only finished, encrypted copies made by pg-backup.sh are sent. Before anything is sent and again afterwards the target is asked
 * WITHOUT an access: if it answers, it is not private and the run is red. (A second public address that a provider can
 * switch on for a bucket is not visible from here: docs/operations/backup-restore.md.) The private age key is not needed
 * by any command and is refused in the environment. Output holds file names, hashes and status numbers, never an address or an
 * access, and neither a size nor a number of copies (YL-074: the size grows with the rows): the log of a public repository is
 * public. Only `get`, which is used on an own machine, names the size.
 * --throwaway-target allows http on this machine, for tests only.
 * Exit codes: 0 ok, 1 failure, 2 refused input.
 */
import { createHash, createHmac } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, openSync, readSync, closeSync, realpathSync, renameSync, rmSync, statSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { pathToFileURL } from "node:url";

const NAME = /^yula-backup-(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z-\d+\.dump\.age$/;
const EMPTY = createHash("sha256").update("").digest("hex");
const IDLE_MS = 60_000;
const TRIES = 3;
const MOST_BYTES = 5_000_000_000; // what the providers take in one request

class Stop extends Error {
  constructor(message, code = 1) {
    super(message);
    this.code = code;
  }
}

const hmac = (key, text) => createHmac("sha256", key).update(text).digest();
const encode = (text) => encodeURIComponent(text).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** AWS Signature Version 4 for one request; returns the headers to send. Checked against AWS's published example. */
export function sign({ method, url, headers = {}, payloadHash, keyId, secret, region, now }) {
  const stamp = now.toISOString().replace(/[-:]|\.\d{3}/g, "");
  const day = stamp.slice(0, 8);
  const all = { ...headers, host: url.host, "x-amz-content-sha256": payloadHash, "x-amz-date": stamp };
  const names = Object.keys(all).sort();
  const query = [...url.searchParams].map(([k, v]) => `${encode(k)}=${encode(v)}`).sort().join("&");
  const canonical = [method, url.pathname, query, ...names.map((n) => `${n}:${String(all[n]).trim()}`), "", names.join(";"), payloadHash].join("\n");
  const scope = `${day}/${region}/s3/aws4_request`;
  const text = ["AWS4-HMAC-SHA256", stamp, scope, createHash("sha256").update(canonical).digest("hex")].join("\n");
  const key = hmac(hmac(hmac(hmac(`AWS4${secret}`, day), region), "s3"), "aws4_request");
  const signature = createHmac("sha256", key).update(text).digest("hex");
  return { ...all, authorization: `AWS4-HMAC-SHA256 Credential=${keyId}/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}` };
}

function readTarget(env, throwaway) {
  for (const value of Object.values(env)) {
    if (value?.includes("AGE-SECRET-KEY-")) throw new Stop("a private age key is in the environment; it has no place here", 2);
  }
  const missing = ["YULA_BACKUP_TARGET_URL", "YULA_BACKUP_TARGET_KEY_ID", "YULA_BACKUP_TARGET_SECRET"].filter((n) => !env[n]);
  if (missing.length) throw new Stop(`not set: ${missing.join(", ")}`, 2);
  let url;
  try {
    url = new URL(env.YULA_BACKUP_TARGET_URL);
  } catch {
    throw new Stop("YULA_BACKUP_TARGET_URL is not an address", 2);
  }
  const local = throwaway && url.protocol === "http:" && url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !local) throw new Stop("YULA_BACKUP_TARGET_URL must begin with https://", 2);
  if (url.username || url.password || url.search || url.hash) throw new Stop("YULA_BACKUP_TARGET_URL may hold only host, bucket and folder", 2);
  if (!/^\/[A-Za-z0-9][A-Za-z0-9._-]*(\/[A-Za-z0-9][A-Za-z0-9._-]*)*\/?$/.test(url.pathname)) {
    throw new Stop("YULA_BACKUP_TARGET_URL must name a bucket (plain letters, digits, dot, dash)", 2);
  }
  const [bucket, ...folder] = url.pathname.split("/").filter(Boolean);
  const region = env.YULA_BACKUP_TARGET_REGION || "auto";
  return { origin: url.origin, bucket, folder: folder.map((f) => `${f}/`).join(""), region, keyId: env.YULA_BACKUP_TARGET_KEY_ID, secret: env.YULA_BACKUP_TARGET_SECRET };
}

/** One request. `file` (a path) or `body` (a short text) is sent; `into` gets the body of a 200 answer; otherwise the start of the text is returned. */
function once(target, method, key, { query = {}, headers = {}, file, body, payloadHash = EMPTY, anonymous = false, into } = {}) {
  const url = new URL(`${target.origin}/${target.bucket}${key ? `/${target.folder}${key}` : ""}`);
  for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
  const signed = anonymous ? headers : sign({ method, url, headers, payloadHash, now: new Date(), ...target });
  // Node would write the query its own way; the signature covers this spelling.
  const search = [...url.searchParams].map(([k, v]) => `${encode(k)}=${encode(v)}`).join("&");
  return new Promise((resolve, reject) => {
    const req = (url.protocol === "https:" ? https : http).request(
      { protocol: url.protocol, hostname: url.hostname, port: url.port, path: url.pathname + (search ? `?${search}` : ""), method, agent: false,
        rejectUnauthorized: true, // also when NODE_TLS_REJECT_UNAUTHORIZED says otherwise
        headers: file ? { ...signed, "content-length": statSync(file).size } : signed },
      (res) => {
        const done = (extra) => resolve({ status: res.statusCode, headers: res.headers, ...extra });
        if (into && res.statusCode === 200) return void pipeline(res, ...into).then(() => done({}), reject);
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (part) => { if (text.length < 4_000_000) text += part; });
        res.on("error", reject);
        res.on("end", () => done({ text }));
      },
    );
    req.setTimeout(IDLE_MS, () => req.destroy(new Error("no answer in time")));
    // A target that is full answers and hangs up while we still send: give its answer a moment before the broken line counts.
    const broken = (error) => (file ? setTimeout(reject, 500, error) : reject(error));
    req.on("error", broken);
    if (file) pipeline(createReadStream(file), req).catch(broken);
    else req.end(body);
  });
}

const full = (answer) => answer.status === 507 || /<Code>[A-Za-z]*(Quota|StorageFull|InsufficientStorage|CapExceeded)[A-Za-z]*<\/Code>/i.test(answer.text ?? "");

/** A fault of the network or of the provider is tried again; a refusal or a full target is not. */
async function ask(target, method, key, makeOptions = () => ({})) {
  let last;
  for (let attempt = 1; attempt <= TRIES; attempt++) {
    if (attempt > 1) await new Promise((r) => setTimeout(r, 1000 * attempt));
    try {
      const answer = await once(target, method, key, makeOptions());
      if (answer.status < 500 || full(answer)) return { ...answer, again: attempt > 1 };
      last = `answer ${answer.status}`;
    } catch (error) {
      last = error.code ?? "the connection broke";
    }
  }
  throw new Stop(`the target is away (${last}, ${TRIES} tries)`);
}

function mustBe(answer, wanted, what) {
  if (answer.status === wanted) return answer;
  if (full(answer)) throw new Stop(`${what}: the target is full (answer ${answer.status})`);
  const code = /<Code>([A-Za-z]{1,60})<\/Code>/.exec(answer.text ?? "")?.[1];
  throw new Stop(`${what}: refused (answer ${answer.status}${code ? `, ${code}` : ""})`);
}

/** Without an access the target must refuse. An unclear answer counts as not private. */
async function mustBePrivate(target, key, query) {
  const { status } = await ask(target, "GET", key, () => ({ anonymous: true, query }));
  if (![400, 401, 403].includes(status)) throw new Stop(`the target is not private: it answered ${status} to somebody without an access`);
}

/** Fetch a copy and count what really arrived. With `file` it is also written there. */
async function fetchCopy(target, name, file) {
  let hash, bytes;
  const answer = await ask(target, "GET", name, () => {
    hash = createHash("sha256");
    bytes = 0;
    const count = new Transform({
      transform(part, _encoding, next) {
        hash.update(part);
        bytes += part.length;
        next(null, part);
      },
    });
    const sink = file ? createWriteStream(file, { mode: 0o600 }) : async (source) => { for await (const part of source) void part; };
    return { into: [count, sink] };
  });
  mustBe(answer, 200, "reading back");
  return { sha256: hash.digest("hex"), bytes, promised: answer.headers["x-amz-meta-sha256"] };
}

function checkCopy(file) {
  const name = path.basename(file);
  if (!NAME.test(name)) throw new Stop("only a finished copy made by pg-backup.sh is sent (yula-backup-<time>-<number>.dump.age)", 2);
  if (!existsSync(file)) throw new Stop("the copy does not exist", 2);
  const head = Buffer.alloc(22);
  const fd = openSync(file, "r");
  readSync(fd, head, 0, 22, 0);
  closeSync(fd);
  if (head.toString("latin1") !== "age-encryption.org/v1\n") throw new Stop("this file is not encrypted with age; it is not sent", 2);
  return name;
}

async function put(target, file) {
  const name = checkCopy(file);
  const { size } = statSync(file);
  if (size > MOST_BYTES) throw new Stop("the copy is larger than 5 GB; providers do not take that in one piece");
  const [hash, md5] = [createHash("sha256"), createHash("md5")];
  for await (const part of createReadStream(file)) {
    hash.update(part);
    md5.update(part);
  }
  const sha256 = hash.digest("hex");
  await mustBePrivate(target, "", { "list-type": "2", "max-keys": "1", ...(target.folder ? { prefix: target.folder } : {}) });
  // A place can hide its list and still hand out every copy: ask for one that is there, before the new one is sent.
  const earlier = (await list(target)).copies.at(-1);
  if (earlier) await mustBePrivate(target, earlier.name);
  const there = await ask(target, "HEAD", name);
  if (there.status !== 404) {
    if (there.status === 200) throw new Stop("a copy with this name is already there; nothing is overwritten");
    mustBe(there, 404, "looking for the name");
  }
  // A bucket that keeps copies for a time asks for content-md5.
  const headers = { "content-type": "application/octet-stream", "content-md5": md5.digest("base64"), "x-amz-meta-sha256": sha256 };
  const sent = await ask(target, "PUT", name, () => ({ file, payloadHash: sha256, headers }));
  // When only the answer to the first try was lost, a locked bucket refuses the second one: what lies there decides.
  if (!sent.again || full(sent)) mustBe(sent, 200, "sending");
  const back = await fetchCopy(target, name);
  if (back.sha256 !== sha256 || back.bytes !== size) throw new Stop("what came back is not what was sent");
  await mustBePrivate(target, name);
  // The note comes last: whatever stops the run before this line leaves a copy that does not count.
  const note = `${sha256}\n`;
  const noteHeaders = { "content-type": "text/plain", "content-md5": createHash("md5").update(note).digest("base64") };
  const noted = await ask(target, "PUT", `${name}.ok`, () => ({ body: note, payloadHash: createHash("sha256").update(note).digest("hex"), headers: noteHeaders }));
  if (noted.status !== 200 && noted.again && !full(noted)) mustBe(await ask(target, "HEAD", `${name}.ok`), 200, "leaving the note");
  else mustBe(noted, 200, "leaving the note");
  console.log(`stored and read back: ${name}\nsha256=${sha256}`);
}

/** Every copy at the target, oldest first; `ok`: its note is there. `bytes` counts the notes too. */
async function list(target) {
  const found = [];
  const notes = new Set();
  let bytes = 0;
  let token;
  do {
    const query = { "list-type": "2", prefix: `${target.folder}yula-backup-`, ...(token ? { "continuation-token": token } : {}) };
    const { text } = mustBe(await ask(target, "GET", "", () => ({ query })), 200, "listing");
    if (!text.includes("<ListBucketResult")) throw new Stop("listing: the answer is not a list");
    for (const [, item] of text.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
      const name = /<Key>([^<]*)<\/Key>/.exec(item)?.[1].slice(target.folder.length) ?? "";
      const size = Number(/<Size>(\d+)<\/Size>/.exec(item)?.[1] ?? 0);
      const time = NAME.exec(name);
      bytes += size;
      if (name.endsWith(".ok")) notes.add(name.slice(0, -3));
      if (time) found.push({ name, size, at: Date.UTC(time[1], time[2] - 1, time[3], time[4], time[5], time[6]) });
    }
    const more = /<IsTruncated>true<\/IsTruncated>/.test(text);
    const next = /<NextContinuationToken>([^<]+)<\/NextContinuationToken>/.exec(text)?.[1].replace(/&amp;/g, "&");
    if (more && (!next || next === token)) throw new Stop("listing: the list is cut");
    token = more ? next : undefined;
  } while (token);
  const copies = found.map((copy) => ({ ...copy, ok: notes.has(copy.name) })).sort((a, b) => a.at - b.at || (a.name < b.name ? -1 : 1));
  return { copies, bytes };
}

function newestGood(copies) {
  const last = copies.filter((copy) => copy.ok).at(-1);
  if (!last) throw new Stop(copies.length ? "there is no copy at the target that was read back whole" : "there is no copy at the target");
  return last;
}

async function newest(target, maxAgeHours, keepDays, maxTotalMb) {
  const { copies: all, bytes } = await list(target);
  const last = newestGood(all);
  const hours = (Date.now() - last.at) / 3_600_000;
  console.log(`newest copy: ${last.name}\nage_hours=${hours.toFixed(2)}`);
  if (all.some((copy) => !copy.ok)) console.log("at least one copy was never read back whole and does not count");
  if (last.size === 0) throw new Stop("the newest copy is empty");
  if (hours < -0.1) throw new Stop("the newest copy is dated in the future");
  if (hours > maxAgeHours) {
    const warning = Number.isFinite(keepDays) ? `; the last copy is removed ${keepDays} days after it was made: switch the removal rule off or fetch the copy before that` : "";
    throw new Stop(`the newest copy is older than ${maxAgeHours} hours${warning}`);
  }
  // Providers remove within a day after the time is over.
  const late = all.some((copy) => Date.now() - copy.at > (keepDays + 1) * 86_400_000);
  if (late) throw new Stop(`at least one copy is older than ${keepDays} days; the rule that removes old ones does not work`);
  if (bytes > maxTotalMb * 1_000_000) throw new Stop(`everything together is more than ${maxTotalMb} MB`);
}

async function get(target, wanted, dir, expected) {
  const root = realpathSync(path.resolve(import.meta.dirname, "../.."));
  if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new Stop("the directory does not exist", 2);
  const out = realpathSync(dir);
  if (`${out}/`.startsWith(`${root}/`)) throw new Stop("the directory is inside the repository; refused", 2);
  let name = wanted;
  if (wanted === "newest") {
    const { copies } = await list(target);
    name = newestGood(copies).name;
    if (copies.at(-1).name !== name) console.log(`a newer copy is there that was never read back whole: ${copies.at(-1).name}`);
  }
  if (!NAME.test(name)) throw new Stop("not the name of a copy", 2);
  const file = path.join(out, name);
  if (existsSync(file)) throw new Stop("the file is already there; nothing is overwritten", 2);
  const part = `${file}.partial`;
  try {
    const got = await fetchCopy(target, name, part);
    // The note at the target catches damage. Against somebody who can write there only the hash from the job's log helps.
    const want = expected ?? got.promised;
    if (!want) throw new Stop("the copy carries no hash; give the one from the job's log with --sha256");
    if (got.sha256 !== want) throw new Stop("the copy is not the one that was made: its hash is different");
    renameSync(part, file);
    console.log(`file=${file}\nbytes=${got.bytes}\nsha256=${got.sha256}\nhash compared with: ${expected ? "the given one" : "the note at the target"}`);
  } finally {
    rmSync(part, { force: true });
  }
}

async function main(argv, env) {
  const args = argv.filter((a) => a !== "--throwaway-target");
  const option = (name) => {
    const at = args.indexOf(name);
    return at < 0 ? undefined : (args.splice(at, 2)[1] ?? "");
  };
  const [hours, days, mb, sha256] = [option("--max-age-hours") ?? "20", option("--keep-days"), option("--max-total-mb"), option("--sha256")];
  const [command, ...rest] = args;
  const count = { put: 1, newest: 0, get: 2 }[command];
  const number = (text) => text === undefined || /^\d{1,6}$/.test(text);
  if (count !== rest.length || ![hours, days, mb].every(number) || (sha256 !== undefined && !/^[0-9a-f]{64}$/.test(sha256))) {
    throw new Stop("usage: put <file> | newest [--max-age-hours <n>] [--keep-days <n>] [--max-total-mb <n>] | get <name|newest> <dir> [--sha256 <hex>]", 2);
  }
  const target = readTarget(env, argv.includes("--throwaway-target"));
  if (command === "put") await put(target, rest[0]);
  else if (command === "newest") await newest(target, Number(hours), Number(days ?? Infinity), Number(mb ?? Infinity));
  else await get(target, rest[0], rest[1], sha256);
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main(process.argv.slice(2), process.env).catch((error) => {
    // An unexpected error can quote the address: only its code is shown.
    console.error(`private-target: ${error instanceof Stop ? error.message : `unexpected fault (${error.code ?? error.name})`}`);
    process.exitCode = error instanceof Stop ? error.code : 1;
  });
}
