import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

/**
 * A database provider may sign with an authority of its own. The jobs at GitHub then need that public file before they can check the
 * server: the step below writes it, and the address of the login names its place. The step is run here as it stands in the workflow.
 */
const ROOT = path.resolve(import.meta.dirname, "..");
const JOBS = [["db-backup.yml", "Encrypted backup (output outside the checkout)"], ["purge-count.yml", "Look at every table with a period, without a number"], ["purge-db.yml", "Run purge_expired (dry-run unless confirmed)"]] as const;
const NAME = "The provider's own certificate authority, when it has one (a public file, no secret)";
// Read as GitHub reads it: a step that stands at the wrong depth makes the whole file unreadable, and no job starts.
const { parse: parseYaml } = createRequire(import.meta.url)("../node_modules/.pnpm/node_modules/yaml") as { parse: (text: string) => unknown };
type Step = { name?: string; if?: string; run?: string; env?: Record<string, string> };
const steps = (job: string) => Object.values((parseYaml(readFileSync(path.join(ROOT, ".github/workflows", job), "utf8")) as { jobs: Record<string, { steps: Step[] }> }).jobs).flatMap((one) => one.steps);
const AT_GITHUB = "/home/runner/work/_temp/yula-database-ca.crt";

/** Made here, without a key that still exists; valid on 2020-01-01 only. */
const ENDED = `-----BEGIN CERTIFICATE-----
MIIBeDCCAR+gAwIBAgIUHpYKMvf/hIFz7jMnivCWpuVx33UwCgYIKoZIzj0EAwIw
EjEQMA4GA1UEAwwHbWFkZS11cDAeFw0yMDAxMDEwMDAwMDBaFw0yMDAxMDIwMDAw
MDBaMBIxEDAOBgNVBAMMB21hZGUtdXAwWTATBgcqhkjOPQIBBggqhkjOPQMBBwNC
AAT1HOCaBZTpGGx0/KyN4q4dDZnmApuqa3Au1K4gIKU0WFFv1Dg9fOCQ05N5Ym8g
R43NfPs4v/Kt+u2jd20DACRXo1MwUTAdBgNVHQ4EFgQUAQuEyXjwqTsiVvutBFHJ
CyBLlrUwHwYDVR0jBBgwFoAUAQuEyXjwqTsiVvutBFHJCyBLlrUwDwYDVR0TAQH/
BAUwAwEB/zAKBggqhkjOPQQDAgNHADBEAiBRTcdzvUc6ppzyuJ6ixICXX4gweQgi
YqJsVoV0gsz78AIgd7p2YRdYbTEuKsRK42xzLRMVckXhaG6sDDoJT+xXqVA=
-----END CERTIFICATE-----`;

let temp: string;
beforeEach(() => { temp = mkdtempSync(path.join(tmpdir(), "yl-ca-")); });
afterEach(() => { rmSync(temp, { recursive: true, force: true }); });

const env = (more: Record<string, string>) => ({ PATH: process.env.PATH, HOME: temp, ...more }) as unknown as NodeJS.ProcessEnv;
function step(job: string): string {
  const own = steps(job).find((one) => one.name === NAME);
  expect(own?.env).toEqual({ CA: "${{ vars.YULA_DATABASE_CA }}" });
  return own?.run ?? "";
}
const run = (job: string, CA: string) => spawnSync("bash", ["-c", step(job)], { encoding: "utf8", env: env({ RUNNER_TEMP: temp, CA }) });
const written = () => path.join(temp, "yula-database-ca.crt");
function certificate(): string {
  const made = spawnSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", path.join(temp, "key"), "-subj", "/CN=made-up", "-days", "2"], { encoding: "utf8", env: env({}) });
  expect(made.status, made.stderr).toBe(0);
  return made.stdout.trim();
}

describe.each(JOBS)("%s", (job, next) => {
  it("stands before the step that connects", () => {
    const order = steps(job).map((one) => one.name);
    expect(order.filter((name) => name === NAME)).toHaveLength(1);
    expect(order.indexOf(NAME) + 1).toBe(order.indexOf(next));
    const [own, connects] = [NAME, next].map((name) => steps(job).find((one) => one.name === name)!);
    expect(own.if).toBe(connects.if); // never left out where the next one runs
  });

  it("without the variable nothing is written and the job goes on", () => {
    const done = run(job, "");
    expect([done.status, done.stdout.trim(), existsSync(written())]).toEqual([0, "none: the certificate comes from a public authority", false]);
  });

  it("writes a valid certificate word for word", () => {
    const pem = certificate();
    expect(run(job, pem)).toMatchObject({ status: 0, stdout: "written\n" });
    expect(readFileSync(written(), "utf8")).toBe(`${pem}\n`);
  });

  it("is red for something else and for one that has ended, and does not print it", () => {
    for (const wrong of ["not a certificate", ENDED]) {
      const done = run(job, wrong);
      expect([done.status, done.stdout.trim(), done.stderr]).toEqual([1, "::error::YULA_DATABASE_CA is no certificate that is valid today", ""]);
    }
  });
});

it.each(["purge-count.yml", "purge-db.yml"])("%s checks the server in both cases", (job) => {
  const connects = steps(job).at(-1)!;
  expect(connects.env?.PGSSLMODE).toBe("verify-full");
  const line = connects.run!.split("\n").find((one) => one.includes("PGSSLROOTCERT"))!;
  const root = () => spawnSync("bash", ["-c", `set -euo pipefail\n${line}\nprintf %s "$PGSSLROOTCERT"`], { encoding: "utf8", env: env({ RUNNER_TEMP: temp }) }).stdout;
  expect(root()).toBe("system");
  run(job, certificate());
  expect(root()).toBe(written());
});

it("every workflow can be read as YAML and has a job", () => {
  const files = readdirSync(path.join(ROOT, ".github/workflows")).filter((name) => /\.ya?ml$/.test(name));
  expect(files.length).toBeGreaterThan(5);
  for (const name of files) {
    const read = () => parseYaml(readFileSync(path.join(ROOT, ".github/workflows", name), "utf8")) as { jobs?: object };
    expect(read, name).not.toThrow();
    expect(Object.keys(read().jobs ?? {}).length, name).toBeGreaterThan(0);
  }
  expect(() => parseYaml("steps:\n    - name: a\n      run: b\n      - name: c\n        run: d\n")).toThrow();
});

it("the backup takes an address that names this place, and refuses the file without the check", () => {
  const parse = (query: string) => spawnSync("perl", [path.join(ROOT, "scripts/backup/pgurl.pl")], { encoding: "utf8", env: env({ PGURL_MODE: "any", PGURL_IN: `postgres://site_backup.abc:x@db.example:5432/site?${query}` }) });
  const good = parse(`sslmode=verify-full&sslrootcert=${AT_GITHUB}`);
  expect([good.status, good.stderr]).toEqual([0, ""]);
  expect(good.stdout).toContain(`export PGSSLROOTCERT='${AT_GITHUB}'`);
  expect(good.stdout).toContain("export PGUSER='site_backup.abc'"); // a session pooler puts the project behind the login's name
  expect(parse(`sslmode=require&sslrootcert=${AT_GITHUB}`).status).toBe(2);
});

// The whole step runs as it stands in the workflow. Only psql is replaced: it notes that it was called, and nothing connects.
describe.each(["purge-count.yml", "purge-db.yml"])("%s takes one form of address", (job) => {
  const REFUSED = { status: 1, stdout: "::error::The address of the database must begin with postgres:// or postgresql:// and hold no question mark.\n", stderr: "", called: false };
  const plain = "db.example.com:5432/site";
  const start = (DATABASE_URL: string) => {
    const bin = path.join(temp, "bin");
    const note = path.join(temp, "called");
    rmSync(note, { force: true });
    mkdirSync(bin, { recursive: true });
    writeFileSync(path.join(bin, "psql"), `#!/bin/sh\nprintf '%s' "$1" > "${note}"\nexit 2\n`, { mode: 0o755 });
    const done = spawnSync("bash", ["-c", steps(job).at(-1)!.run!], { encoding: "utf8", env: env({ PATH: `${bin}:${process.env.PATH}`, RUNNER_TEMP: temp, GITHUB_STEP_SUMMARY: path.join(temp, "summary"), SCHEMA: "public", DRY_RUN: "true", PGSSLMODE: "verify-full", DATABASE_URL }) });
    return { status: done.status, stdout: done.stdout, stderr: done.stderr, called: existsSync(note) && readFileSync(note, "utf8") };
  };

  it.each([
    "?sslmode=require", "?sslmode=disable", "?application_name=x&sslrootcert=/x", "?ssl=true", "?host=other.example.com", "?a=b&hostaddr=192.0.2.1", "?service=x",
    "?%73slmode=disable", "?%73slmode=require&%73slrootcert=/none", "?%68ost=other.example.com", "?application_name=count", "?",
  ])("refuses a question mark: %s", (tail) => {
    for (const scheme of ["postgres", "postgresql"]) expect(start(`${scheme}://site_x:pw@${plain}${tail}`)).toEqual(REFUSED);
  });

  it.each([
    "host=db.example.com user=site_x password=pw dbname=site sslmode=disable", "host=db.example.com dbname=site sslmode=require sslrootcert=/none",
    "host=db.example.com dbname=site", "service=x", "site", "", " postgres://db.example.com/site", "POSTGRES://db.example.com/site", "https://db.example.com/site",
    "host=db.example.com application_name=postgres://x",
  ])("refuses another beginning: %s", (address) => {
    expect(start(address)).toEqual(REFUSED);
  });

  it.each(["postgres", "postgresql"])("hands a plain %s:// address on word for word", (scheme) => {
    const address = `${scheme}://site_x.abc:p%3Fw@${plain}`; // a question mark inside a password is written %3F
    const done = start(address);
    expect(done.called).toBe(address);
    expect(done.stdout).toContain("got no answer from the database");
  });
});
