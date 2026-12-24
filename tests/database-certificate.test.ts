import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

/**
 * A database provider may sign with an authority of its own. The jobs at GitHub then need that public file before they can check the
 * server: the step below writes it, and the address of the login names its place. The step is run here as it stands in the workflow.
 */
const ROOT = path.resolve(import.meta.dirname, "..");
const JOBS = [["db-backup.yml", "Encrypted backup (output outside the checkout)"], ["purge-count.yml", "Look at every table with a period, without a number"]] as const;
const NAME = "      - name: The provider's own certificate authority";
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
  const file = readFileSync(path.join(ROOT, ".github/workflows", job), "utf8");
  const own = file.slice(file.indexOf(NAME)).split("\n      - name:", 1)[0];
  expect(own).toContain("CA: ${{ vars.YULA_DATABASE_CA }}");
  const lines = own.slice(own.indexOf("run: |\n") + 7).split("\n");
  const end = lines.findIndex((line) => !line.startsWith(" ".repeat(10)));
  return lines.slice(0, end).map((line) => line.slice(10)).join("\n");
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
    const file = readFileSync(path.join(ROOT, ".github/workflows", job), "utf8");
    expect(file.split(NAME)).toHaveLength(2);
    expect(file.indexOf(NAME)).toBeLessThan(file.indexOf(`- name: ${next}`));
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

it("the backup takes an address that names this place, and refuses the file without the check", () => {
  const parse = (query: string) => spawnSync("perl", [path.join(ROOT, "scripts/backup/pgurl.pl")], { encoding: "utf8", env: env({ PGURL_MODE: "any", PGURL_IN: `postgres://site_backup.abc:x@db.example:5432/site?${query}` }) });
  const good = parse(`sslmode=verify-full&sslrootcert=${AT_GITHUB}`);
  expect([good.status, good.stderr]).toEqual([0, ""]);
  expect(good.stdout).toContain(`export PGSSLROOTCERT='${AT_GITHUB}'`);
  expect(good.stdout).toContain("export PGUSER='site_backup.abc'"); // a session pooler puts the project behind the login's name
  expect(parse(`sslmode=require&sslrootcert=${AT_GITHUB}`).status).toBe(2);
});
