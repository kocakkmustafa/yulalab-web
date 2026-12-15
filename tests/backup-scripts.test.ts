import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "..");
const backup = path.join(root, "scripts/backup/pg-backup.sh");
const restore = path.join(root, "scripts/backup/restore-drill.sh");

const outside = mkdtempSync(path.join(tmpdir(), "yula-backup-guard-"));
afterAll(() => {
  if (readdirSync(outside).length === 0) rmdirSync(outside);
});

function run(script: string, args: string[], env: Record<string, string>) {
  return spawnSync("bash", [script, ...args], {
    env: Object.assign({} as NodeJS.ProcessEnv, { PATH: process.env.PATH ?? "" }, env),
    encoding: "utf8",
  });
}

const baseBackupEnv = {
  YULA_BACKUP_DATABASE_URL: "postgres://u@localhost:1/x",
  YULA_BACKUP_AGE_RECIPIENT: "age1exampleplaceholder",
};

describe("pg-backup.sh guards", () => {
  it("refuses a missing recipient with exit 2", () => {
    const r = run(backup, [outside], { YULA_BACKUP_DATABASE_URL: baseBackupEnv.YULA_BACKUP_DATABASE_URL });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("YULA_BACKUP_AGE_RECIPIENT");
  });

  it("refuses a recipient that is not an age public key", () => {
    const r = run(backup, [outside], { ...baseBackupEnv, YULA_BACKUP_AGE_RECIPIENT: "notakey" });
    expect(r.status).toBe(2);
  });

  it("refuses an output directory inside the repository", () => {
    const r = run(backup, [path.join(root, "docs")], baseBackupEnv);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("inside the repository");
  });
});

describe("restore-drill.sh guards", () => {
  const args = ["a.age", "id.txt", "out.json"];
  const src = { YULA_BACKUP_DATABASE_URL: "postgres://u@localhost:1/x" };

  it("refuses a remote target host with exit 2", () => {
    const r = run(restore, args, { ...src, YULA_RESTORE_DRILL_URL: "postgres://u@db.example.com/yula_restore_drill_a" });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("localhost");
  });

  it("refuses a local target with the wrong database name with exit 2", () => {
    const r = run(restore, args, { ...src, YULA_RESTORE_DRILL_URL: "postgres://u@localhost:5432/production" });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("yula_restore_drill_");
  });

  it("refuses a host override in the query string with exit 2", () => {
    const r = run(restore, args, {
      ...src,
      YULA_RESTORE_DRILL_URL: "postgres://u@localhost/yula_restore_drill_a?host=db.example.com",
    });
    expect(r.status).toBe(2);
  });
});

describe("restore-drill.sh target gate fails closed", () => {
  const args = ["a.age", "id.txt", "out.json"];
  const src = { YULA_BACKUP_DATABASE_URL: "postgres://u@localhost:1/x" };
  const good = "postgres://u@localhost:5432/yula_restore_drill_a";
  const refused = (url: string, extra: Record<string, string> = {}) => {
    const r = run(restore, args, { ...src, YULA_RESTORE_DRILL_URL: url, ...extra });
    expect(r.status).toBe(2);
    return r;
  };
  const refuseQueries = (queries: string[]) => {
    for (const q of queries) refused(`postgres://u@localhost/yula_restore_drill_a${q}`);
  };

  it("refuses a percent-coded host parameter name (%68ost=)", () => {
    refuseQueries(["?%68ost=db.example.com", "?%68ostaddr=203.0.113.9", "?h%6Fst=db.example.com"]);
  });

  it("refuses dbname in the query string", () => {
    refuseQueries(["?dbname=postgres", "?%64bname=postgres", "?sslmode=disable"]);
  });

  it("refuses any query string, fragment, empty host or odd path", () => {
    refuseQueries(["?", "#x"]);
    refused("postgres:///yula_restore_drill_a");
    refused("postgres://u@/yula_restore_drill_a");
    refused("postgres://u@local%68ost/yula_restore_drill_a");
    refused("postgres://u@localhost/yula_restore_drill_a/../production");
    refused("postgres://u@localhost/yula_restore_drill_%61");
  });

  for (const name of ["PGHOST", "PGHOSTADDR", "PGSERVICE", "PGSERVICEFILE", "PGDATABASE"]) {
    it(`refuses when ${name} is set in the environment`, () => {
      const r = refused(good, { [name]: "203.0.113.9" });
      expect(r.stderr).toContain(name);
    });
  }

  it("does not echo the URL or password in error output", () => {
    const r = refused("postgres://u:s3cretpw@db.example.com/yula_restore_drill_a");
    expect(r.stdout + r.stderr).not.toContain("s3cretpw");
  });
});

describe("connection URLs never appear in child argv", () => {
  const bin = mkdtempSync(path.join(tmpdir(), "yula-backup-stubs-"));
  const log = path.join(bin, "calls.log");
  const stub = (name: string, extra: string) =>
    writeFileSync(
      path.join(bin, name),
      [
        "#!/usr/bin/env bash",
        `printf '${name} ARGV:%s\\n' "$*" >> "${log}"`,
        `printf '${name} ENV:host=%s pass=%s db=%s hostaddr=%s\\n' "$PGHOST" "$PGPASSWORD" "$PGDATABASE" "$PGHOSTADDR" >> "${log}"`,
        extra,
        "",
      ].join("\n"),
    );
  stub("pg_dump", "echo dump");
  stub("psql", "true");
  // Like the real pg_restore: without --dbname/-d it ignores PGDATABASE and prints the dump's SQL to stdout.
  stub(
    "pg_restore",
    'cat >/dev/null; has=0; for a in "$@"; do case "$a" in --dbname=*|-d) has=1;; esac; done; [ "$has" = 1 ] || echo "LEAKED-SQL-FROM-DUMP"',
  );
  stub(
    "age",
    'out=""; prev=""; for a in "$@"; do [ "$prev" = "-o" ] && out="$a"; prev="$a"; done; if [ -n "$out" ]; then cat >"$out"; else true; fi',
  );
  for (const n of ["pg_dump", "psql", "pg_restore", "age"]) chmodSync(path.join(bin, n), 0o755);
  afterAll(() => rmSync(bin, { recursive: true, force: true }));
  const withStubs = (env: Record<string, string>) => ({ ...env, PATH: `${bin}:${process.env.PATH ?? ""}` });
  const lines = () => readFileSync(log, "utf8").split("\n");

  it("pg-backup.sh hands the URL to pg_dump through PG* env only", () => {
    const outDir = mkdtempSync(path.join(tmpdir(), "yula-backup-out-"));
    try {
      const r = run(
        backup,
        [outDir],
        withStubs({ ...baseBackupEnv, YULA_BACKUP_DATABASE_URL: "postgres://bob:s3cretpw@db.example.com:6543/prod?sslmode=require" }),
      );
      expect(r.status).toBe(0);
      const dumpArgv = lines().find((l) => l.startsWith("pg_dump ARGV:")) ?? "";
      expect(dumpArgv).toContain("pg_dump ARGV:");
      expect(dumpArgv).not.toMatch(/s3cretpw|postgres:|db\.example\.com|dbname/);
      expect(lines()).toContain("pg_dump ENV:host=db.example.com pass=s3cretpw db=prod hostaddr=");
      expect(r.stdout + r.stderr).not.toContain("s3cretpw");
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });

  it("pg-backup.sh refuses a URL with an unknown or percent-coded query key", () => {
    for (const q of ["?%68ost=x", "?host=x", "?service=x"]) {
      const r = run(backup, [outside], withStubs({ ...baseBackupEnv, YULA_BACKUP_DATABASE_URL: `postgres://u@h.example.com/d${q}` }));
      expect(r.status).toBe(2);
    }
  });

  it("restore-drill.sh hands both URLs to psql/pg_restore through PG* env only", () => {
    const work = mkdtempSync(path.join(tmpdir(), "yula-restore-work-"));
    try {
      writeFileSync(path.join(work, "a.age"), "x");
      writeFileSync(path.join(work, "id.txt"), "x");
      const r = run(
        restore,
        [path.join(work, "a.age"), path.join(work, "id.txt"), path.join(work, "o.json")],
        withStubs({
          YULA_BACKUP_DATABASE_URL: "postgres://bob:srcpw@db.example.com/prod",
          YULA_RESTORE_DRILL_URL: "postgres://u:tgtpw@localhost:5432/yula_restore_drill_a",
        }),
      );
      expect(r.status).toBe(0);
      const argvLines = lines().filter((l) => l.includes(" ARGV:"));
      expect(argvLines.length).toBeGreaterThan(1);
      for (const l of argvLines) expect(l).not.toMatch(/srcpw|tgtpw|postgres:|--dbname=(?!yula_restore_drill_a)/);
      expect(lines()).toContain("pg_restore ENV:host=localhost pass=tgtpw db=yula_restore_drill_a hostaddr=127.0.0.1");
      expect(r.stdout + r.stderr).not.toMatch(/srcpw|tgtpw/);
      // pg_restore must get the target database name explicitly, as a bare name (no URL, host or password).
      const restoreArgv = lines().find((l) => l.startsWith("pg_restore ARGV:")) ?? "";
      expect(restoreArgv).toMatch(/--dbname=yula_restore_drill_a(\s|$)/);
      expect(restoreArgv).not.toMatch(/srcpw|tgtpw|postgres:|localhost|127\.0\.0\.1|@/);
      // Its stdout (the dump SQL when no database is given) must not reach the script's output or result file.
      expect(r.stdout + r.stderr).not.toContain("LEAKED-SQL-FROM-DUMP");
      expect(readFileSync(path.join(work, "o.json"), "utf8")).not.toContain("LEAKED-SQL-FROM-DUMP");
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});
