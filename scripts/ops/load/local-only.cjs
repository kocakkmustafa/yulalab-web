/* eslint-disable @typescript-eslint/no-require-imports -- `--require` loads CommonJS only. */
/**
 * YL-076: loaded into the site's process before anything else (`--require`), only by scripts/ops/load/stand.ts.
 *  1. No connection leaves this computer: every socket to another host fails before a name is looked up.
 *  2. The addresses of the two mail providers are answered by the pretended ones of the run; one that is not there is refused.
 *  3. The parent process learns which port this process itself holds, so that it never talks to another program.
 *  4. Times of the database driver (waiting for a connection, running a statement) and memory go to the parent process.
 */
const net = require("node:net");
const { performance } = require("node:perf_hooks");

const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  // net.connect passes its already normalised [options, callback] as one array.
  const list = Array.isArray(args[0]) ? args[0] : args;
  const first = list[0];
  const options = first !== null && typeof first === "object" ? first
    : typeof first === "string" && !/^\d+$/.test(first) ? { path: first }
    : { port: first, host: typeof list[1] === "string" ? list[1] : undefined };
  const host = options.host ?? "localhost";
  if (!options.path && !LOOPBACK.has(host)) {
    process.send?.({ kind: "blocked" });
    process.nextTick(() => this.destroy(Object.assign(new Error("load run: only this computer"), { code: "ECONNREFUSED" })));
    return this;
  }
  return connect.apply(this, args);
};

const { LOAD_PROVIDER_URL: sendgrid, LOAD_GOOGLE_URL: google, LOAD_SES_URL: ses } = process.env;
const PRETENDED = new Map([["api.sendgrid.com", sendgrid], ["gmail.googleapis.com", google], ["oauth2.googleapis.com", google], ["email.eu-central-1.amazonaws.com", ses]]);
const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const address = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
  if (!PRETENDED.has(address.hostname)) return realFetch(input, init);
  const pretended = PRETENDED.get(address.hostname);
  if (pretended) return realFetch(new URL(address.pathname, pretended), init);
  process.send?.({ kind: "blocked" }); // A sender this run does not pretend: never the real one.
  return Promise.reject(Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } }));
};

if (process.send) {
  const listen = net.Server.prototype.listen;
  net.Server.prototype.listen = function (...args) {
    this.once("listening", () => process.send({ kind: "listening", port: this.address()?.port }));
    return listen.apply(this, args);
  };
  let samples = [];
  const timed = (kind, target, name) => {
    const original = target[name];
    target[name] = function (...args) {
      const started = performance.now();
      const done = () => samples.push([kind, performance.now() - started]);
      const last = args.length - 1;
      if (typeof args[last] === "function") {
        const callback = args[last];
        args[last] = function (...results) {
          done();
          return callback.apply(this, results);
        };
        return original.apply(this, args);
      }
      const result = original.apply(this, args);
      if (typeof result?.then === "function") result.then(done, done);
      return result;
    };
  };
  try {
    const pg = require(require.resolve("pg", { paths: [process.cwd()] }));
    timed("query", pg.Client.prototype, "query");
    timed("wait", Object.getPrototypeOf(pg.Pool.prototype), "connect");
  } catch {
    process.send({ kind: "untimed" }); // The report then has no such part, which is red.
  }
  const memory = () => {
    const { heapUsed, external, rss } = process.memoryUsage();
    return { used: heapUsed + external, rss }; // `external` holds the buffers.
  };
  setInterval(() => {
    process.send({ kind: "sample", ...memory(), samples });
    samples = [];
  }, 1_000).unref();
  process.on("message", (message) => {
    if (message !== "collect") return;
    globalThis.gc?.();
    process.send({ kind: "collected", ...memory() });
  });
  process.channel?.unref();
}
