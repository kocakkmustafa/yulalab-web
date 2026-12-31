import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dsrBody, leadBody, send } from "./helpers/forms-requests";

/**
 * YL-092: two things keep the forms from taking a new message or request, and each is enough alone: the switch
 * LEADS_ENABLED, and an address of the database. The other routes (a link of a mail, counting, mail run, deletion,
 * closing) do not ask that switch: they are held by the missing address.
 */
const opened = vi.hoisted(() => vi.fn());
vi.mock("@/server/db", async (original) => ({
  ...(await original<typeof import("@/server/db")>()),
  getPool: async (role: string) => { opened(role); throw new Error("the test has no database"); },
}));

const ROLES = ["intake", "mail", "purge", "tally"] as const;
const ADDRESSES = ROLES.map((role) => `YULA_${role.toUpperCase()}_DATABASE_URL`);

describe("forms without a database address", () => {
  beforeEach(() => {
    opened.mockClear();
    for (const name of Object.keys(process.env)) if (/^YULA_|_ENABLED$|SECRET|DATABASE/.test(name)) vi.stubEnv(name, undefined);
  });
  afterEach(() => vi.unstubAllEnvs());

  const both = [["leads", leadBody], ["dsr", dsrBody]] as const;
  it("with no setting at all there is no database, and both forms refuse", async () => {
    const { databaseUrl } = await import("@/server/db");
    expect(ROLES.map((role) => databaseUrl(role))).toEqual(ROLES.map(() => undefined));
    for (const [surface, body] of both) expect([surface, (await send(surface, body())).status]).toEqual([surface, 503]);
    expect(opened).not.toHaveBeenCalled();
  });
  it.each([undefined, "0", "true"])("with an address typed in by hand but LEADS_ENABLED=%j, both forms still refuse and open no connection", async (value) => {
    for (const name of ADDRESSES) vi.stubEnv(name, "postgres://nobody@127.0.0.1:1/none");
    vi.stubEnv("LEADS_ENABLED", value);
    for (const [surface, body] of both) {
      const answer = await send(surface, body());
      expect([surface, answer.status, ((await answer.json()) as { error: string }).error]).toEqual([surface, 503, "not_accepting_submissions"]);
    }
    expect(opened).not.toHaveBeenCalled();
  });
  it("with the switch on but no address, both forms refuse", async () => {
    vi.stubEnv("LEADS_ENABLED", "1");
    vi.spyOn(console, "error").mockImplementation(() => {});
    for (const [surface, body] of both) expect([surface, (await send(surface, body())).status]).toEqual([surface, 503]);
    vi.restoreAllMocks();
  });
});
