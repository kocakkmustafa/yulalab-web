import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { TLSSocket } from "node:tls";
import { promisify } from "node:util";
import pg from "pg";
import * as runner from "../scripts/db/migrate.mjs";
import { parseTarget, withHostCheck } from "../scripts/db/migrate.mjs";

// YL-051 b (WEB-255/204): a real TLS handshake with the exact `ssl` object the migration runner hands to `pg` for
// `sslmode=verify-full`. A throwaway CA, a second (wrong) CA and server certificates are generated at test time with
// `openssl` into a temporary directory that is removed afterwards; no private key is committed. The server is a minimal
// PostgreSQL front end: it answers the SSLRequest with `S`, completes the TLS handshake and then sends a FATAL
// ErrorResponse carrying a marker. So "the marker came back" proves the certificate and host name were accepted, and a
// TLS error proves they were refused during the handshake, so the client sent its startup message (user, database) only over a
// verified channel (the front end does not record what it received; this is what Node's TLS socket guarantees, not a capture).
// The CI PostgreSQL service has no TLS (it would need a `ci.yml` change); this front end needs none. A local run against a real
// PostgreSQL 18 with ssl=on and the same kind of certificates is recorded in the YL-051 receipt (H evidence), not repeated here.
const SCRIPT = path.resolve(import.meta.dirname, "../scripts/db/migrate.mjs");
const exec = promisify(execFile);
const MARKER = "yl051-tls-front-end-reached";
const SSL_REQUEST_CODE = 80877103;
// A spawned runner is a full Node start plus a TLS handshake; the default 5 s is too tight on a loaded runner.
const SPAWN_TIMEOUT_MS = 30_000;

type Pem = { key: string; cert: string };
let dir: string;
let goodCa: Pem;
let wrongCa: Pem;
const servers: Server[] = [];

const openssl = (args: string[]) => execFileSync("openssl", args, { cwd: dir, stdio: ["ignore", "ignore", "pipe"] });
const read = (name: string) => readFileSync(path.join(dir, name), "utf8");

/** A self-signed CA with a fresh P-256 key. */
function makeCa(name: string): Pem {
  openssl(["ecparam", "-name", "prime256v1", "-genkey", "-noout", "-out", `${name}.key`]);
  writeFileSync(path.join(dir, `${name}.ext`), "basicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\nsubjectKeyIdentifier=hash\n");
  openssl(["req", "-new", "-key", `${name}.key`, "-subj", `/CN=${name}`, "-out", `${name}.csr`]);
  openssl(["x509", "-req", "-in", `${name}.csr`, "-signkey", `${name}.key`, "-days", "2", "-sha256", "-extfile", `${name}.ext`, "-out", `${name}.crt`]);
  return { key: read(`${name}.key`), cert: read(`${name}.crt`) };
}

/** A server certificate for `san` (e.g. `DNS:localhost,IP:127.0.0.1`) signed by the CA `caName`. */
function makeServerCert(name: string, caName: string, san: string): Pem {
  openssl(["ecparam", "-name", "prime256v1", "-genkey", "-noout", "-out", `${name}.key`]);
  writeFileSync(path.join(dir, `${name}.ext`), `basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=serverAuth\nsubjectAltName=${san}\n`);
  openssl(["req", "-new", "-key", `${name}.key`, "-subj", `/CN=${name}`, "-out", `${name}.csr`]);
  openssl(["x509", "-req", "-in", `${name}.csr`, "-CA", `${caName}.crt`, "-CAkey", `${caName}.key`, "-CAcreateserial", "-days", "2", "-sha256", "-extfile", `${name}.ext`, "-out", `${name}.crt`]);
  return { key: read(`${name}.key`), cert: read(`${name}.crt`) };
}

/** Starts the PostgreSQL TLS front end on a free loopback port and returns the port. */
async function startFrontEnd(server: Pem, chain: string): Promise<number> {
  const srv = createServer((raw: Socket) => {
    raw.once("data", (first) => {
      if (first.length < 8 || first.readInt32BE(0) !== 8 || first.readInt32BE(4) !== SSL_REQUEST_CODE) return raw.destroy();
      raw.write("S");
      const tls = new TLSSocket(raw, { isServer: true, key: server.key, cert: server.cert + chain });
      tls.on("error", () => tls.destroy());
      tls.once("data", () => {
        // ErrorResponse: S FATAL, C 28000, M <marker>.
        const fields = Buffer.from(`SFATAL\0C28000\0M${MARKER}\0\0`, "utf8");
        const header = Buffer.alloc(5);
        header.write("E", 0);
        header.writeInt32BE(fields.length + 4, 1);
        tls.end(Buffer.concat([header, fields]));
      });
    });
    raw.on("error", () => raw.destroy());
  });
  servers.push(srv);
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
  return (srv.address() as { port: number }).port;
}

/**
 * Connects with the config the runner's default `connect` builds for `url` (parseTarget, then withHostCheck), adding only the test CA to
 * its `ssl` object (the runner itself trusts Node's CA list only). `bare` skips withHostCheck to show what `pg` alone does. Returns the
 * error message: the marker means the handshake and the identity check passed.
 */
async function connectWith(url: string, ca: string, bare = false): Promise<string> {
  const target = parseTarget(url);
  if (target.error !== undefined) throw new Error(target.error);
  expect(target.config.ssl).toEqual({ rejectUnauthorized: true });
  const config = bare ? target.config : withHostCheck(target.config);
  const client = new pg.Client({ ...config, ssl: { ...(config.ssl as object), ca }, connectionTimeoutMillis: 5000 });
  client.on("error", () => undefined);
  try {
    await client.connect();
    return "connected";
  } catch (error) {
    return (error as Error).message;
  } finally {
    await client.end().catch(() => undefined);
  }
}

/** Variables removed from the spawned runner's environment so a developer's shell cannot change what the spawned tests prove. */
const SCRUBBED = ["PGUSER", "PGPORT", "PGHOST", "PGPASSWORD", "PGPASSFILE", "PGSSLMODE", "PGSSLNEGOTIATION", "PGDATABASE", "PGOPTIONS", "PGHOSTADDR",
  "PGSERVICE", "PGSERVICEFILE", "NODE_PG_FORCE_NATIVE", "NODE_EXTRA_CA_CERTS", "NODE_OPTIONS", "NODE_USE_SYSTEM_CA", "SSL_CERT_FILE", "SSL_CERT_DIR",
  "YULA_MIGRATE_TARGET", "YULA_MIGRATE_SCHEMA", "YULA_MIGRATE_ORDER_FILE", "YULA_MIGRATE_MIGRATIONS_DIR"];

/**
 * Runs `migrate.mjs plan` against `url` with only `extraCa` (a CA file for NODE_EXTRA_CA_CERTS) added to a scrubbed environment.
 * After YL-051 a (#396) a loopback target refuses CA variables unless `--throwaway-db <database>` names it, so the flag is passed
 * when the runner has it; before #396 the runner has no such flag and accepts the variable for a loopback target.
 */
async function runPlan(url: string, extraCa?: string): Promise<{ code: number; stdout: string }> {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of SCRUBBED) delete env[name];
  env.MIGRATION_DATABASE_URL = url;
  const args = [SCRIPT, "plan"];
  if (extraCa) {
    env.NODE_EXTRA_CA_CERTS = extraCa;
    const flag = (runner as Record<string, unknown>).THROWAWAY_FLAG;
    if (typeof flag === "string") args.push(flag, "db");
  }
  return exec(process.execPath, args, { env }).then(
    (ok) => ({ code: 0, stdout: ok.stdout }),
    (error: { code: number; stdout: string }) => ({ code: error.code, stdout: error.stdout }),
  );
}

describe("migration runner verify-full against a real TLS handshake (throwaway certificates)", () => {
  let ports: { good: number; wrongName: number; wrongCa: number; dnsOnly: number };

  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "yula-tls-"));
    goodCa = makeCa("good-ca");
    wrongCa = makeCa("wrong-ca");
    const good = makeServerCert("good-server", "good-ca", "DNS:localhost,IP:127.0.0.1");
    const wrongName = makeServerCert("wrong-name-server", "good-ca", "DNS:db.example.com");
    const wrongCaServer = makeServerCert("wrong-ca-server", "wrong-ca", "DNS:localhost,IP:127.0.0.1");
    const dnsOnly = makeServerCert("dns-only-server", "good-ca", "DNS:localhost");
    ports = {
      dnsOnly: await startFrontEnd(dnsOnly, goodCa.cert),
      good: await startFrontEnd(good, goodCa.cert),
      wrongName: await startFrontEnd(wrongName, goodCa.cert),
      wrongCa: await startFrontEnd(wrongCaServer, wrongCa.cert),
    };
  });

  afterAll(async () => {
    await Promise.all(servers.map((srv) => new Promise((resolve) => srv.close(resolve))));
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("succeeds with the right CA and a matching host name (DNS name and IP address)", async () => {
    expect(await connectWith(`postgres://u:p@localhost:${ports.good}/db?sslmode=verify-full`, goodCa.cert)).toBe(MARKER);
    expect(await connectWith(`postgres://u:p@127.0.0.1:${ports.good}/db?sslmode=verify-full`, goodCa.cert)).toBe(MARKER);
  });

  it("fails when the certificate names another host (a tunnel to a database whose certificate is for its own name)", async () => {
    for (const host of ["localhost", "127.0.0.1"]) {
      const message = await connectWith(`postgres://u:p@${host}:${ports.wrongName}/db?sslmode=verify-full`, goodCa.cert);
      expect(message, host).not.toBe(MARKER);
      expect(message, host).toMatch(/does not match certificate's altnames|is not in the cert's altnames/);
    }
  });

  it("checks an IP target against the IP itself: a certificate for `localhost` only is refused on 127.0.0.1", async () => {
    const url = `postgres://u:p@127.0.0.1:${ports.dnsOnly}/db?sslmode=verify-full`;
    const message = await connectWith(url, goodCa.cert);
    expect(message).not.toBe(MARKER);
    expect(message).toMatch(/IP: 127\.0\.0\.1 is not in the cert's list/);
    // What `pg` does without withHostCheck: no server name for an IP host, so Node checks against "localhost" and accepts.
    expect(await connectWith(url, goodCa.cert, true)).toBe(MARKER);
    // The DNS name on the same server is still accepted.
    expect(await connectWith(`postgres://u:p@localhost:${ports.dnsOnly}/db?sslmode=verify-full`, goodCa.cert)).toBe(MARKER);
  });

  it("withHostCheck keeps every other ssl field and leaves a config without TLS unchanged", () => {
    const plain = { host: "127.0.0.1", ssl: false };
    expect(withHostCheck(plain)).toBe(plain);
    const none = { host: "127.0.0.1" };
    expect(withHostCheck(none)).toBe(none);
    const checked = withHostCheck({ host: "10.0.0.5", port: 5432, ssl: { rejectUnauthorized: true } }) as { port: number; ssl: { rejectUnauthorized: boolean; checkServerIdentity: unknown } };
    expect(checked.port).toBe(5432);
    expect(checked.ssl.rejectUnauthorized).toBe(true);
    expect(typeof checked.ssl.checkServerIdentity).toBe("function");
  });

  it("fails when the server certificate is signed by a CA the client does not trust", async () => {
    for (const port of [ports.wrongCa, ports.good]) {
      const ca = port === ports.good ? wrongCa.cert : goodCa.cert;
      const message = await connectWith(`postgres://u:p@localhost:${port}/db?sslmode=verify-full`, ca);
      expect(message, String(port)).not.toBe(MARKER);
      expect(message, String(port)).toMatch(/self[- ]signed certificate in certificate chain|unable to (get local issuer|verify)/);
    }
  });

  it("the spawned runner (Node's CA list only) refuses the throwaway-CA server during the handshake", async () => {
    const result = await runPlan(`postgres://u:p@localhost:${ports.good}/db?sslmode=verify-full`);
    expect(result.code).toBe(1);
    expect(result.stdout).not.toContain(MARKER);
    expect(result.stdout).toMatch(/^ERROR: .*(self[- ]signed certificate in certificate chain|unable to (get local issuer|verify))/m);
  }, SPAWN_TIMEOUT_MS);

  it("the spawned runner's default connect checks the IP itself (NODE_EXTRA_CA_CERTS = test CA, 127.0.0.1)", async () => {
    const caFile = path.join(dir, "good-ca.crt");
    const good = await runPlan(`postgres://u:p@127.0.0.1:${ports.good}/db?sslmode=verify-full`, caFile);
    expect(good.code).toBe(1);
    expect(good.stdout).toContain(MARKER);
    const dnsOnly = await runPlan(`postgres://u:p@127.0.0.1:${ports.dnsOnly}/db?sslmode=verify-full`, caFile);
    expect(dnsOnly.code).toBe(1);
    expect(dnsOnly.stdout).not.toContain(MARKER);
    expect(dnsOnly.stdout).toMatch(/^ERROR: .*IP: 127\.0\.0\.1 is not in the cert's list/m);
  }, SPAWN_TIMEOUT_MS);

});
