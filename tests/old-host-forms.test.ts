import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dsrBody, leadBody, send } from "./helpers/forms-requests";

/**
 * YL-092: after the move the old host still has a version of this site. Two things keep its forms from taking a new message or
 * request, and each is enough alone: the switch LEADS_ENABLED, and an address of the database. The other routes (a link of a
 * mail, counting, mail run, deletion, closing) do not ask that switch: they are held by the missing address. The file of the old host here gives it neither.
 * What was typed into the host's own settings page is not in this repository and is not shown by this test.
 */
const opened = vi.hoisted(() => vi.fn());
vi.mock("@/server/db", async (original) => ({
  ...(await original<typeof import("@/server/db")>()),
  getPool: async (role: string) => { opened(role); throw new Error("the test has no database"); },
}));

const text = readFileSync(path.resolve(import.meta.dirname, "../netlify.toml"), "utf8");
/** Every NAME = "value" below a heading that ends in `environment`, in any context. */
function settingsOf(toml: string): Record<string, string> {
  const found: Record<string, string> = {};
  let inside = false;
  for (const line of toml.split("\n")) {
    if (/^\s*\[/.test(line)) inside = /environment"?\s*\]/.test(line);
    else if (inside && /^\s*[^#\s]/.test(line)) {
      const [, name, value] = /^\s*"?(\w+)"?\s*=\s*"([^"]*)"\s*$/.exec(line) ?? [];
      if (!name) throw new Error(`a setting that could not be read: ${line}`);
      found[name] = value;
    }
  }
  return found;
}
const ROLES = ["intake", "mail", "purge", "tally"] as const;
const ADDRESSES = ROLES.map((role) => `YULA_${role.toUpperCase()}_DATABASE_URL`);

describe("the old host's forms after the move", () => {
  beforeEach(() => {
    opened.mockClear();
    for (const name of Object.keys(process.env)) if (/^YULA_|_ENABLED$|SECRET|DATABASE/.test(name)) vi.stubEnv(name, undefined);
    for (const [name, value] of Object.entries(settingsOf(text))) vi.stubEnv(name, value);
  });
  afterEach(() => vi.unstubAllEnvs());

  it("its file names these five settings: no form switch, no address of a database, no secret", () => {
    expect(Object.keys(settingsOf(text)).sort()).toEqual(["BRAAVOLABS_DEMO_ENABLED", "LIFEOS_DEMO_ENABLED", "NODE_VERSION", "OSTINATO_DEMO_ENABLED", "PNPM_VERSION"]);
    const said = text.replace(/^\s*#.*$/gm, "");
    expect(said).not.toMatch(/LEADS_ENABLED|STUDIO_ENABLED|DATABASE|SECRET|postgres/i);
    // Settings written in one line under another heading would pass by the reader above.
    expect(said).not.toMatch(/environment"?\s*=|environment\./);
  });
  it("the reader sees a setting in every context", () => {
    expect(settingsOf('[context."x".environment]\n  LEADS_ENABLED = "1"\n[[headers]]\n  for = "/"\n')).toEqual({ LEADS_ENABLED: "1" });
    expect(() => settingsOf("[build.environment]\nA = 'b'\n")).toThrow("could not be read");
  });

  const both = [["leads", leadBody], ["dsr", dsrBody]] as const;
  it("with that file alone it has no database, and both forms refuse", async () => {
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
