// Local `wrangler dev` for the checks that run a finished `pnpm cf:build` (cloudflare-ready-check.mjs,
// cloudflare-headers-check.mjs). No login, no deploy; the server is stopped when `run` ends.
import { spawn, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readProfile } from "./cloudflare-profile.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const PORT = 3352;

// The profile's own entry (YL-032) and what it imports; they lie outside `.open-next`.
const ENTRY_FILES = ["cloudflare-worker.mjs", "cloudflare-ready-files.mjs", "cloudflare-start.mjs", "cloudflare-root-pages.mjs"];

/**
 * Copies the finished build to `dir`, with the page cache a deploy would fill; returns the copy's `.open-next`.
 * Without `entry` the copy starts as a deploy would: with the `main` of the committed profile.
 */
/**
 * The committed profile without its guard (which refuses exactly this) and with the entry under test. Its name is no Worker of
 * ours, so a copy left behind could never replace one. YL-092: wrangler wants a database on this computer for each Hyperdrive
 * binding, or it does not start; it gets a port where nothing listens.
 */
export const localConfig = (committed, entry) => ({
  ...committed, name: "local-check-only", $schema: undefined, build: undefined, main: entry ?? committed.main,
  ...(committed.hyperdrive ? { hyperdrive: committed.hyperdrive.map((b) => ({ ...b, localConnectionString: "postgres://local:local@127.0.0.1:1/local" })) } : {}),
});

export function copyBuild(dir, { entry, cache = true, profile = "preview" } = {}) {
  const out = path.join(dir, ".open-next");
  mkdirSync(dir, { recursive: true });
  const cp = spawnSync("cp", [process.platform === "darwin" ? "-Rc" : "-R", path.join(root, ".open-next"), out], { encoding: "utf8" });
  if (cp.status !== 0) throw new Error(`copy failed: ${cp.stderr}`);
  if (cache) cpSync(path.join(out, "cache"), path.join(out, "assets/cdn-cgi/_next_cache"), { recursive: true });
  for (const f of ENTRY_FILES) cpSync(path.join(root, "scripts", f), path.join(dir, "scripts", f));
  writeFileSync(path.join(dir, "wrangler.json"), JSON.stringify(localConfig(readProfile(root, profile), entry)));
  return out;
}

// node:http, because fetch() adds an Accept-Language header of its own.
export const get = (url, headers = {}, method = "GET", body = undefined) => new Promise((resolve, reject) => {
  http.request({ method, host: "127.0.0.1", port: PORT, path: url, headers: { ...headers, host: "localhost" }, agent: false }, (res) => {
    const chunks = [];
    res.on("data", (c) => chunks.push(c)).on("error", reject).on("end", () => {
      const own = Object.entries(res.headers).filter(([k]) => !/^(date|connection|keep-alive|transfer-encoding|content-length)$/.test(k));
      resolve({ status: res.statusCode, headers: Object.fromEntries(own), body: Buffer.concat(chunks).toString("utf8") });
    });
  }).on("error", reject).end(body);
});

/**
 * `/_next/data/<build>/en/x.json` leads to `/x` as `/en/x` does; Next then names the target in `x-nextjs-redirect` instead of
 * `Location`. It may repeat what the visitor sent (a token in the query) only as a redirect, and only to exactly this address.
 */
export function isOwnDataRedirect(url, status, target) {
  const [, page, query] = /^\/_next\/data\/[^/]+\/en(\/[^/\\?][^?]*)\.json(\?.*)?$/.exec(url) ?? [];
  return (status === 307 || status === 308) && page !== undefined && target === page + (query ?? "");
}

const told = ({ status, headers, body }) => {
  const own = "cf-cache-status" in headers && headers.etag ? { ...headers, etag: headers.etag.replace(/[0-9a-f]{32}/, "of this copy") } : headers;
  return JSON.stringify([status, own, body]).replace(/nonce(-|=\\+")[\w+/=-]+/g, "nonce");
};
/**
 * Whether two copies of one build give the same answer: status, every header, every character of the page. Left out are the
 * nonce, new in every answer, and the value of an ETag of the asset layer, which it makes locally from path and time of the
 * file; that there is one and its form are compared. The ETag of any other answer is compared whole.
 */
export const sameAnswer = (a, b) => told(a) === told(b);

export async function serve(dir, run) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLOUDFLARE|CF|WRANGLER)_/.test(k)));
  const child = spawn(path.join(root, "node_modules/.bin/wrangler"), ["dev", "--local", "--port", String(PORT), "--config", "wrangler.json"], {
    cwd: dir, detached: true, env: { ...env, WRANGLER_SEND_METRICS: "false", WRANGLER_HIDE_BANNER: "true", CLOUDFLARE_CF_FETCH_ENABLED: "false", CI: "1" },
  });
  const stop = () => { process.kill(-child.pid, "SIGTERM"); process.exit(130); };
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, stop);
  let log = "";
  for (const s of [child.stdout, child.stderr]) s.on("data", (d) => { log += d; });
  try {
    for (let i = 0; !/Ready on/.test(log); i += 1) {
      if (i > 240 || child.exitCode !== null) throw new Error(`wrangler dev did not start:\n${log.slice(-2000)}`);
      await new Promise((r) => setTimeout(r, 500));
    }
    await run();
    return log;
  } finally {
    for (const signal of ["SIGINT", "SIGTERM"]) process.removeListener(signal, stop);
    const closed = new Promise((r) => child.once("exit", r));
    if (child.exitCode === null) { process.kill(-child.pid, "SIGTERM"); await closed; }
  }
}
