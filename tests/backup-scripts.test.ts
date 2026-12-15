import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmdirSync } from "node:fs";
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
