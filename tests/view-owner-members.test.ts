import { readdirSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { requireTestDatabaseUrl } from "./helpers/attribution-db";
import { migrationText, openRoleDatabase, type RoleDatabase } from "./helpers/role-database";

/**
 * YL-074: the owner of the two purge views owns views and functions that work with its rights. A login that is a member of it,
 * directly or through another role, could use them all or replace them. Every migration from 0020 on that gives this owner
 * something refuses to run while there is such a member. A new migration that names the owner is taken into this test by itself.
 */
vi.setConfig({ testTimeout: 60_000 });
const FILES = readdirSync(path.resolve(import.meta.dirname, "../db/migrations"))
  .filter((file) => /^\d{4}_.*\.sql$/.test(file) && file >= "0020" && migrationText(file).includes("yulalab.view_owner_role"))
  .sort();
const REFUSED = "the view owner must have no login, no way past row security and no member that acts with its rights";
/** `tally` came with 0027: the files before it do not know it. */
const loginsOf = (file: string) => ["intake", "mail", "purge", "count", ...(file >= "0027" ? ["tally" as const] : [])] as const;

// 0020 to 0022 may not run again once 0025 is there: each group has the state in which all its files may.
const GROUPS = [
  { schema: "t_vom_a", last: "0022_field_speed_counts.sql", files: FILES.filter((file) => file < "0023") },
  { schema: "t_vom_b", last: undefined, files: FILES.filter((file) => file >= "0023") },
];

it("looks at every file", () => {
  expect(FILES.map((file) => file.slice(0, 4))).toEqual(expect.arrayContaining(["0020", "0021", "0022", "0023", "0024", "0025", "0026", "0027"]));
});

describe.each(GROUPS)("a wrong member of the view owner ($schema)", ({ schema, last, files }) => {
  let db: RoleDatabase;
  const group = `${schema}_group`;
  const stranger = `${schema}_stranger`;
  const dropExtra = () => db.admin.query(`DROP ROLE IF EXISTS ${group}, ${stranger}`);
  beforeAll(async () => {
    requireTestDatabaseUrl(); // this file creates roles: never without the throwaway database
    db = await openRoleDatabase(schema, last);
    await dropExtra();
    await db.admin.query(`CREATE ROLE ${group} NOLOGIN; CREATE ROLE ${stranger} LOGIN`);
  }, 180_000);
  afterAll(async () => {
    if (!db) return;
    await dropExtra();
    await db.close();
  });

  it.each(files)("%s", async (file) => {
    const text = migrationText(file);
    const owner = db.role.viewowner;
    const refuses = async (what: string, make: string, undo: string) => {
      await db.admin.query(make);
      try {
        await expect(db.apply(text), what).rejects.toThrow(REFUSED);
      } finally {
        await db.admin.query(undo);
      }
    };
    await db.apply(text); // as it should be: nothing to refuse
    for (const login of loginsOf(file)) { // a login without its setting would not be looked at
      await expect(db.apply(`SELECT set_config('yulalab.${login}_role', '', true); ${text}`), login).rejects.toThrow("must name existing roles");
    }
    await refuses("a login", `ALTER ROLE ${owner} LOGIN`, `ALTER ROLE ${owner} NOLOGIN`);
    await refuses("past row security", `ALTER ROLE ${owner} BYPASSRLS`, `ALTER ROLE ${owner} NOBYPASSRLS`);
    await refuses("somebody else who inherits", `GRANT ${owner} TO ${stranger} WITH INHERIT TRUE, SET FALSE`, `REVOKE ${owner} FROM ${stranger}`);
    for (const login of loginsOf(file)) {
      const name = db.role[login];
      await refuses(`${login}, by SET ROLE only`, `GRANT ${owner} TO ${name} WITH INHERIT FALSE, SET TRUE`, `REVOKE ${owner} FROM ${name}`);
      await refuses(`${login}, through another role`,
        `GRANT ${owner} TO ${group} WITH INHERIT FALSE, SET TRUE; GRANT ${group} TO ${name} WITH INHERIT FALSE, SET TRUE`,
        `REVOKE ${group} FROM ${name}; REVOKE ${owner} FROM ${group}`);
    }
    await db.apply(text);
  });
});
