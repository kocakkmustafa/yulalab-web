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

it("every written command that starts a shell script names bash: the files carry no right to be started", () => {
  const pages = ["docs/operations/backup-restore.md", ...readdirSync(path.join(root, "scripts/backup")).filter((f) => f.endsWith(".sh")).map((f) => `scripts/backup/${f}`)];
  const bare = pages.flatMap((page) => [...readFileSync(path.join(root, page), "utf8").matchAll(/(\S+) (scripts\/\S+\.sh) <[^\n]*/g)].filter((m) => !m[1].endsWith("bash")).map((m) => `${page}: ${m[0]}`));
  expect(bare).toEqual([]);
});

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
  stub("psql", "echo 1");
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
        withStubs({ ...baseBackupEnv, YULA_BACKUP_DATABASE_URL: "postgres://bob:s3cretpw@db.example.com:6543/prod?sslmode=verify-full" }),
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

// WEB-199: environment and output hardening.
describe("child environment, PGSSLMODE, stderr and JSON hardening", () => {
  const bin = mkdtempSync(path.join(tmpdir(), "yula-backup-hard-"));
  const log = path.join(bin, "calls.log");
  const stub = (name: string, body: string) => {
    writeFileSync(
      path.join(bin, name),
      ["#!/usr/bin/env bash", `env | sed 's/^/${name} ENV:/' >> "${log}"`, body, ""].join("\n"),
    );
    chmodSync(path.join(bin, name), 0o755);
  };
  const reset = () => writeFileSync(log, "");
  const logLines = () => readFileSync(log, "utf8").split("\n");
  afterAll(() => rmSync(bin, { recursive: true, force: true }));
  const withStubs = (env: Record<string, string>) => ({ ...env, PATH: `${bin}:${process.env.PATH ?? ""}` });

  const poison = {
    FOO_PARENT_SECRET: "parent-secret",
    PGOPTIONS: "-c search_path=evil",
    PGPASSFILE: "/nonexistent/passfile",
    PGSSLROOTCERT: "/nonexistent/root.crt",
    HOME: tmpdir(),
  };
  const dbPattern = "yula_restore_drill_a";
  const tgt = `postgres://u:tgtpw@localhost:5432/${dbPattern}`;
  const srcUrl = "postgres://bob:srcpw@db.example.com/prod";
  // YL-055: the copy itself is only made over a connection whose certificate is checked.
  const safeUrl = `${srcUrl}?sslmode=verify-full`;

  const setup = (tables: string) => {
    stub("pg_dump", "echo dump");
    stub("age", 'out=""; prev=""; for a in "$@"; do [ "$prev" = "-o" ] && out="$a"; prev="$a"; done; if [ -n "$out" ]; then cat >"$out"; else true; fi');
    stub("pg_restore", "cat >/dev/null");
    stub("psql", `case "$*" in *pg_tables*) printf '%s\\n' ${tables};; *) echo 3;; esac`);
  };

  const drill = (env: Record<string, string>, tables = "'public.t'") => {
    setup(tables);
    reset();
    const work = mkdtempSync(path.join(tmpdir(), "yula-restore-hard-"));
    writeFileSync(path.join(work, "a.age"), "x");
    writeFileSync(path.join(work, "id.txt"), "x");
    const out = path.join(work, "o.json");
    const r = run(restore, [path.join(work, "a.age"), path.join(work, "id.txt"), out], withStubs({ YULA_BACKUP_DATABASE_URL: srcUrl, YULA_RESTORE_DRILL_URL: tgt, ...env }));
    let json = "";
    try {
      json = readFileSync(out, "utf8");
    } catch {}
    rmSync(work, { recursive: true, force: true });
    return { r, json };
  };

  it("pg-backup.sh: two backups into the same directory in the same second do not collide (YENI-27)", () => {
    setup("'public.t'");
    reset();
    const outDir = mkdtempSync(path.join(tmpdir(), "yula-backup-out-"));
    try {
      const a = run(backup, [outDir], withStubs({ ...baseBackupEnv, YULA_BACKUP_DATABASE_URL: safeUrl }));
      const b = run(backup, [outDir], withStubs({ ...baseBackupEnv, YULA_BACKUP_DATABASE_URL: safeUrl }));
      expect(a.status).toBe(0);
      expect(b.status).toBe(0);
      const files = readdirSync(outDir).filter((f) => /^yula-backup-\d{8}T\d{6}Z-\d+\.dump\.age$/.test(f));
      expect(files.length).toBe(2);
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });

  it("pg-backup.sh children do not inherit the parent environment or YULA_*_URL", () => {
    setup("'public.t'");
    reset();
    const outDir = mkdtempSync(path.join(tmpdir(), "yula-backup-out-"));
    try {
      const r = run(backup, [outDir], withStubs({ ...baseBackupEnv, YULA_BACKUP_DATABASE_URL: safeUrl, ...poison }));
      expect(r.status).toBe(0);
      const all = logLines();
      expect(all.some((l) => l.startsWith("pg_dump ENV:PGHOST=db.example.com"))).toBe(true);
      expect(all.some((l) => l.startsWith("age ENV:"))).toBe(true);
      for (const l of all) {
        expect(l).not.toMatch(/ENV:(YULA_|FOO_PARENT_SECRET|PGOPTIONS|PGPASSFILE|PGSSLROOTCERT)/);
        expect(l).not.toMatch(/postgres:\/\//);
      }
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });

  it("restore-drill.sh children do not inherit the parent environment or YULA_*_URL", () => {
    const { r } = drill(poison);
    expect(r.status).toBe(0);
    const all = logLines();
    for (const n of ["age", "pg_restore", "psql"]) expect(all.some((l) => l.startsWith(`${n} ENV:`))).toBe(true);
    for (const l of all) {
      expect(l).not.toMatch(/ENV:(YULA_|FOO_PARENT_SECRET|PGOPTIONS|PGPASSFILE|PGSSLROOTCERT)/);
      expect(l).not.toMatch(/postgres:\/\//);
    }
  });

  it("keeps an upstream PGSSLMODE when the URL names none; an explicit URL sslmode wins", () => {
    const outDir = mkdtempSync(path.join(tmpdir(), "yula-backup-out-"));
    try {
      setup("'public.t'");
      reset();
      let r = run(backup, [outDir], withStubs({ ...baseBackupEnv, YULA_BACKUP_DATABASE_URL: srcUrl, PGSSLMODE: "verify-full" }));
      expect(r.status).toBe(0);
      expect(logLines()).toContain("pg_dump ENV:PGSSLMODE=verify-full");
      rmSync(outDir, { recursive: true, force: true });
      const out2 = mkdtempSync(path.join(tmpdir(), "yula-backup-out-"));
      reset();
      r = run(backup, [out2], withStubs({ ...baseBackupEnv, YULA_BACKUP_DATABASE_URL: safeUrl, PGSSLMODE: "require" }));
      expect(r.status).toBe(0);
      expect(logLines()).toContain("pg_dump ENV:PGSSLMODE=verify-full");
      rmSync(out2, { recursive: true, force: true });
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });

  it("restore-drill.sh keeps an upstream PGSSLMODE for psql and pg_restore", () => {
    const { r } = drill({ PGSSLMODE: "verify-full" });
    expect(r.status).toBe(0);
    expect(logLines().filter((l) => l === "pg_restore ENV:PGSSLMODE=verify-full").length).toBe(1);
    expect(logLines().filter((l) => l === "psql ENV:PGSSLMODE=verify-full").length).toBeGreaterThan(0);
  });

  it("no process gets a password, user or address in its argv (a fake env records its argv)", () => {
    setup("'public.t'");
    writeFileSync(path.join(bin, "env"), ["#!/bin/sh", `printf 'env ARGV:%s\\n' "$*" >> "${log}"`, 'exec /usr/bin/env "$@"', ""].join("\n"));
    chmodSync(path.join(bin, "env"), 0o755);
    try {
      const outDir = mkdtempSync(path.join(tmpdir(), "yula-backup-out-"));
      reset();
      const b = run(backup, [outDir], withStubs({ ...baseBackupEnv, YULA_BACKUP_DATABASE_URL: safeUrl }));
      expect(b.status).toBe(0);
      rmSync(outDir, { recursive: true, force: true });
      const { r } = drill({});
      expect(r.status).toBe(0);
      const argv = logLines().filter((l) => l.includes("ARGV:"));
      expect(argv.length).toBeGreaterThan(0);
      for (const l of argv) expect(l).not.toMatch(/srcpw|tgtpw|bob|db\.example\.com|PGPASSWORD|PGUSER|PGHOST/);
    } finally {
      rmSync(path.join(bin, "env"), { force: true });
    }
  });

  it("refuses a weak inherited PGSSLMODE (disable/allow/prefer) for a non-loopback source", () => {
    for (const m of ["disable", "allow", "prefer"]) {
      const b = run(backup, [outside], withStubs({ ...baseBackupEnv, YULA_BACKUP_DATABASE_URL: srcUrl, PGSSLMODE: m }));
      expect(b.status).toBe(2);
      expect(b.stderr).toContain("PGSSLMODE");
    }
    // an explicit sslmode in the URL, or a loopback source, is fine
    setup("'public.t'");
    // One output directory per run: the backup file name carries a one-second timestamp, so two runs into the
    // same directory within the same second would hit the (correct) "output file already exists" refusal.
    const outA = mkdtempSync(path.join(tmpdir(), "yula-backup-out-"));
    const outB = mkdtempSync(path.join(tmpdir(), "yula-backup-out-"));
    try {
      let b = run(backup, [outA], withStubs({ ...baseBackupEnv, YULA_BACKUP_DATABASE_URL: safeUrl, PGSSLMODE: "prefer" }));
      expect(b.status).toBe(0);
      b = run(backup, [outB], withStubs({ ...baseBackupEnv, YULA_BACKUP_DATABASE_URL: "postgres://u@localhost:5432/x", PGSSLMODE: "disable" }));
      expect(b.status).toBe(0);
    } finally {
      rmSync(outA, { recursive: true, force: true });
      rmSync(outB, { recursive: true, force: true });
    }
  });

  it("refuses an unknown upstream PGSSLMODE with exit 2 in both scripts", () => {
    const { r } = drill({ PGSSLMODE: "bogus" });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("PGSSLMODE");
    const b = run(backup, [outside], withStubs({ ...baseBackupEnv, PGSSLMODE: "bogus" }));
    expect(b.status).toBe(2);
    expect(b.stderr).toContain("PGSSLMODE");
  });

  it("pg_restore errors never put dump data on stderr", () => {
    setup("'public.t'");
    stub(
      "pg_restore",
      'cat >/dev/null; printf "pg_restore: error: COPY failed for table \\"t\\": ERROR:  invalid input syntax for type integer: \\"SECRET-ROW-VALUE\\"\\nCONTEXT:  COPY t, line 1, column a: \\"SECRET-ROW-VALUE\\"\\n" >&2; exit 1',
    );
    reset();
    const work = mkdtempSync(path.join(tmpdir(), "yula-restore-err-"));
    try {
      writeFileSync(path.join(work, "a.age"), "x");
      writeFileSync(path.join(work, "id.txt"), "x");
      const r = run(restore, [path.join(work, "a.age"), path.join(work, "id.txt"), path.join(work, "o.json")], withStubs({ YULA_BACKUP_DATABASE_URL: srcUrl, YULA_RESTORE_DRILL_URL: tgt }));
      expect(r.status).not.toBe(0);
      expect(r.stdout + r.stderr).not.toContain("SECRET-ROW-VALUE");
      expect(r.stderr).toContain("pg_restore");
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it("a drill that compared nothing is red, and an earlier result does not stay (YL-055)", () => {
    setup("''");
    const work = mkdtempSync(path.join(tmpdir(), "yula-restore-none-"));
    try {
      for (const f of ["a.age", "id.txt", "o.json"]) writeFileSync(path.join(work, f), "x");
      const r = run(restore, ["a.age", "id.txt", "o.json"].map((f) => path.join(work, f)), withStubs({ YULA_BACKUP_DATABASE_URL: srcUrl, YULA_RESTORE_DRILL_URL: tgt }));
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("nothing was compared");
      expect(readdirSync(work).sort()).toEqual(["a.age", "id.txt"]);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it("result JSON stays valid when a table name contains a double quote or backslash", () => {
    const { r, json } = drill({}, `'public."we""ird"' 'public."back\\slash"'`);
    expect(r.status).toBe(0);
    const parsed = JSON.parse(json);
    expect(parsed.tables.map((t: { table: string }) => t.table)).toEqual(['public."back\\slash"', 'public."we""ird"']); // sorted by bytes, the same on every server
    expect(JSON.parse(r.stdout)).toEqual(parsed);
  });
});

// YL-055: what the copy needs before it leaves the machine. Real tools: scripts/backup/proof.mjs.
describe("pg-backup.sh: certificate, schema, nothing to copy, error text", () => {
  const bin = mkdtempSync(path.join(tmpdir(), "yula-backup-055-"));
  const out = mkdtempSync(path.join(tmpdir(), "yula-backup-055-out-"));
  const log = path.join(bin, "calls.log");
  const stub = (name: string, body: string) => {
    writeFileSync(path.join(bin, name), `#!/usr/bin/env bash\nprintf '${name} %s cert=%s\\n' "$*" "$PGSSLROOTCERT" >> "${log}"\n${body}\n`);
    chmodSync(path.join(bin, name), 0o755);
  };
  const usual = () => {
    writeFileSync(log, "");
    stub("psql", "echo 9");
    stub("pg_dump", "echo dump");
    stub("age", 'while [ "$1" != "-o" ]; do shift; done; cat >"$2"');
  };
  const remote = "postgres://bob:srcpw@db.example.com/prod";
  const backupWith = (url: string, env: Record<string, string> = {}) =>
    run(backup, [out], { ...baseBackupEnv, PATH: `${bin}:${process.env.PATH ?? ""}`, YULA_BACKUP_DATABASE_URL: url, ...env });
  const calls = () => readFileSync(log, "utf8");
  afterAll(() => { for (const d of [bin, out]) rmSync(d, { recursive: true, force: true }); });

  it("refuses a remote database whose certificate is not checked, before any tool runs", () => {
    usual();
    for (const q of ["", "?sslmode=require", "?sslmode=verify-ca", "?sslrootcert=system", "?sslmode=require&sslrootcert=system",
      "?sslmode=verify-ca&sslrootcert=system", "?sslmode=verify-full&sslrootcert=ca.pem", "?sslmode=verify-full&sslrootcert=/a%20b", "?sslmode=verify-full&sslrootcert=/a'b"]) {
      expect(backupWith(remote + q).status, q).toBe(2);
    }
    expect(calls()).toBe("");
  });

  it("hands the certificate list from the URL to both tools, and only that one", () => {
    for (const cert of ["system", "/etc/ssl/provider-ca.pem"]) {
      usual();
      expect(backupWith(`${remote}?sslmode=verify-full&sslrootcert=${cert}`, { PGSSLROOTCERT: "/tmp/other.pem" }).status).toBe(0);
      expect(calls()).toMatch(new RegExp(`^psql .* cert=${cert}$`, "m"));
      expect(calls()).toContain(`pg_dump --format=custom cert=${cert}\n`);
    }
  });

  it("copies one schema when it is named, and refuses anything that is not one plain name", () => {
    usual();
    expect(backupWith(baseBackupEnv.YULA_BACKUP_DATABASE_URL, { YULA_BACKUP_SCHEMA: "yula" }).status).toBe(0);
    expect(calls()).toContain("pg_dump --format=custom --schema=yula cert=");
    expect(calls()).toContain("n.nspname = 'yula'");
    for (const name of ["*", "yula|public", "Yula", "a b", "x' or 1=1 --", "-n"]) {
      expect(backupWith(baseBackupEnv.YULA_BACKUP_DATABASE_URL, { YULA_BACKUP_SCHEMA: name }).status, name).toBe(2);
    }
  });

  it("a place without a table is a fault, and so is a private key next to the copy", () => {
    for (const answer of ["echo 0", "true", "exit 2"]) {
      usual();
      stub("psql", answer);
      expect(backupWith(baseBackupEnv.YULA_BACKUP_DATABASE_URL).status, answer).toBe(1);
      expect(calls()).not.toContain("pg_dump");
    }
    const r = backupWith(baseBackupEnv.YULA_BACKUP_DATABASE_URL, { ANYTHING: "AGE-SECRET-KEY-TEST" });
    expect(r.status).toBe(2);
    expect(r.stderr).not.toContain("AGE-SECRET-KEY");
  });

  it("tables without a single row are a fault: a perfect copy of an empty database is not green", () => {
    const before = readdirSync(out).length;
    usual();
    const asked = path.join(out, "..", "asked.sql");
    stub("psql", `case "$*" in *"count(*)"*) echo 9;; *) cat > "${asked}";; esac`);
    const r = backupWith(baseBackupEnv.YULA_BACKUP_DATABASE_URL);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("not one row");
    const sql = readFileSync(asked, "utf8");
    rmSync(asked);
    expect(sql).toContain("set row_security = off;");
    expect(sql).toContain("not in ('yulalab_migration_ledger', 'yulalab_migration_runner_ledger', 'mail_drain_lease', 'data_request_completion_key')");
    expect(sql).toMatch(/ \\gexec\n$/);
    expect(calls()).not.toContain("pg_dump");
    expect(readdirSync(out).length).toBe(before);
  });

  it("names the kind of a database fault, never its text, and leaves no file", () => {
    const before = readdirSync(out).length;
    for (const [tool, text, kind] of [
      ["psql", 'psql: error: connection to server at "db.example.com" (203.0.113.9), port 5432 failed: timeout', "no-connection"],
      ["pg_dump", 'pg_dump: error: query failed: ERROR:  permission denied for schema secretplace', "permission-denied"],
      ["pg_dump", 'pg_dump: detail: CONTEXT: somebody@example.com', "unknown"],
    ]) {
      usual();
      stub(tool, `echo ${JSON.stringify(text.replaceAll('"', "'"))} >&2; exit 1`);
      const r = backupWith(baseBackupEnv.YULA_BACKUP_DATABASE_URL);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain(kind);
      expect(r.stdout + r.stderr).not.toMatch(/example\.com|203\.0|secretplace/);
    }
    expect(readdirSync(out).length).toBe(before);
  });
});

// YL-055: a lost database has no source to compare with; the copy itself says what must be there.
describe("restore without a source", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "yula-restore-copy-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const DATA = ["COPY site.leads (id, message) FROM stdin;", "1\\ta\\\\nb", "2\\tCOPY x (y) FROM stdin;", "\\\\.", "", "COPY site.\\\"Odd|one\\\" (id) FROM stdin;", "\\\\.", ""];
  const stub = (name: string, body: string) => {
    writeFileSync(path.join(dir, name), `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(path.join(dir, name), 0o755);
  };
  const usual = (data = DATA, restored = 2) => {
    stub("age", "echo x");
    stub("pg_restore", `cat >/dev/null; case "$*" in *--data-only*) printf '${data.map((l) => l.replaceAll("\\\"", '"')).join("\\n")}';; esac`);
    stub("psql", `case "$*" in *pg_tables*) printf '%s\\n' 'site.leads' 'site."Odd|one"';; *leads*) echo ${restored};; *Odd*) echo 0;; esac`);
    for (const f of ["a.age", "id.txt"]) writeFileSync(path.join(dir, f), "x");
  };
  const env = { PATH: `${dir}:${process.env.PATH ?? ""}`, YULA_RESTORE_DRILL_URL: "postgres://u@localhost:5432/yula_restore_drill_a" };
  const files = ["a.age", "id.txt"].map((f) => path.join(dir, f));
  const counts = path.join(root, "scripts/backup/copy-counts.sh");

  it("counts the rows of every table inside the copy, also an empty one, and is red when the copy ends early", () => {
    usual();
    const r = run(counts, files, env);
    expect([r.status, r.stdout]).toEqual([0, 'site."Odd|one"|0\nsite.leads|2\n']);
    for (const data of [DATA.slice(0, 2), ["nothing"]]) {
      usual(data);
      const bad = run(counts, files, env);
      expect(bad.status).toBe(1);
      expect(bad.stdout).toBe("");
    }
  });

  it("the drill compares with the copy, and one missing row is exit 3", () => {
    usual();
    const out = path.join(dir, "o.json");
    const good = run(restore, [...files, out], env);
    expect(good.stderr).toBe("");
    expect(good.status).toBe(0);
    expect(JSON.parse(readFileSync(out, "utf8"))).toMatchObject({ compared_with: "copy", tables_checked: 2, all_tables_match: true });
    usual(DATA, 1);
    expect(run(restore, [...files, out], env).status).toBe(3);
    expect(JSON.parse(readFileSync(out, "utf8")).tables).toContainEqual({ table: "site.leads", source_rows: 2, restored_rows: 1, match: false });
  });

  it("refuses a private key inside the checkout, before anything is opened", () => {
    usual();
    const inside = path.join(root, "package.json");
    for (const r of [run(counts, [files[0], inside], env), run(restore, [files[0], inside, path.join(dir, "o.json")], env)]) {
      expect(r.status).toBe(2);
      expect(r.stderr).toContain("inside the repository");
    }
    const ignored = readFileSync(path.join(root, ".gitignore"), "utf8").split("\n");
    for (const line of ["backup-identity*", "*.age"]) expect(ignored).toContain(line);
  });

  it("a used drill database stops before the restore, and the kind of a failed restore is named", () => {
    usual();
    stub("psql", 'case "$*" in *"not empty"*) exit 3;; esac');
    const used = run(restore, [...files, path.join(dir, "o.json")], env);
    expect(used.status).toBe(1);
    expect(used.stderr).toContain("make a new one for every attempt");
    usual();
    stub("pg_restore", `cat >/dev/null; echo 'pg_restore: error: could not execute query: ERROR:  role "secretname" does not exist' >&2; exit 1`);
    const role = run(restore, [...files, path.join(dir, "o.json")], env);
    expect(role.status).toBe(1);
    expect(role.stderr).toContain("a-role-of-the-copy-is-missing-here");
    expect(role.stderr).not.toContain("secretname");
  });
});
