import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isDatabaseConfigured, validateDatabaseRoleConfiguration } from "@/server/db";
import { GET as mailGet } from "@/app/api/mail/route";
import { GET as purgeGet } from "@/app/api/purge/route";
import { callCronRoute } from "../netlify/lib/call-cron-route";

const NAMES = [
  "YULA_INTAKE_DATABASE_URL",
  "YULA_MAIL_DATABASE_URL",
  "YULA_PURGE_DATABASE_URL",
  "YULA_DATABASE_SCHEMA",
  "YULA_PURGE_ENABLED",
  "CRON_SECRET",
  "MAIL_CRON_SECRET",
] as const;

beforeEach(() => {
  for (const n of NAMES) delete process.env[n];
  process.env.YULA_DATABASE_SCHEMA = "yulalab_private";
});
afterEach(() => {
  for (const n of NAMES) delete process.env[n];
  vi.restoreAllMocks();
});

describe("WEB-178 database role validation is per called role", () => {
  it("intake and mail work without a purge URL", () => {
    process.env.YULA_INTAKE_DATABASE_URL = "postgres://intake:one@db.example/yula";
    process.env.YULA_MAIL_DATABASE_URL = "postgres://mail:two@db.example/yula";
    expect(validateDatabaseRoleConfiguration("intake")).toEqual({ ready: true });
    expect(validateDatabaseRoleConfiguration("mail")).toEqual({ ready: true });
    expect(isDatabaseConfigured("intake")).toBe(true);
    expect(isDatabaseConfigured("mail")).toBe(true);
    expect(isDatabaseConfigured("purge")).toBe(false);
    expect(validateDatabaseRoleConfiguration("purge")).toEqual({ ready: false, reason: "missing_role_database_url" });
    // role-less call keeps the old all-roles requirement
    expect(validateDatabaseRoleConfiguration()).toEqual({ ready: false, reason: "missing_role_database_url" });
  });

  it("two defined roles sharing a PG user are still refused", () => {
    process.env.YULA_INTAKE_DATABASE_URL = "postgres://same:one@db.example/yula";
    process.env.YULA_MAIL_DATABASE_URL = "postgres://SAME:two@db.example/yula";
    expect(validateDatabaseRoleConfiguration("intake")).toEqual({ ready: false, reason: "shared_role_database_identity" });
    expect(isDatabaseConfigured("mail")).toBe(false);
  });

  it("a defined but clashing purge role still refuses the called role", () => {
    process.env.YULA_INTAKE_DATABASE_URL = "postgres://intake:one@db.example/yula";
    process.env.YULA_MAIL_DATABASE_URL = "postgres://mail:two@db.example/yula";
    process.env.YULA_PURGE_DATABASE_URL = "postgres://intake:three@db.example/yula";
    expect(isDatabaseConfigured("intake")).toBe(false);
  });

  it("a schema override on a defined role is still refused", () => {
    process.env.YULA_INTAKE_DATABASE_URL = "postgres://intake:one@db.example/yula?search_path=public";
    expect(validateDatabaseRoleConfiguration("intake")).toEqual({ ready: false, reason: "connection_schema_override" });
  });
});

const req = (path: string, token?: string) =>
  new Request(`https://yulalab.com${path}`, token ? { headers: { authorization: `Bearer ${token}` } } : {});

describe("WEB-178 /api/purge only accepts its own secret", () => {
  it("MAIL_CRON_SECRET gets 401 on /api/purge", async () => {
    process.env.CRON_SECRET = "purge-own-secret";
    process.env.MAIL_CRON_SECRET = "mail-own-secret";
    process.env.YULA_PURGE_ENABLED = "1";
    expect((await purgeGet(req("/api/purge", "mail-own-secret"))).status).toBe(401);
    expect((await purgeGet(req("/api/purge"))).status).toBe(401);
  });

  it("MAIL_CRON_SECRET alone (no CRON_SECRET) is not a purge credential", async () => {
    process.env.MAIL_CRON_SECRET = "mail-own-secret";
    expect((await purgeGet(req("/api/purge", "mail-own-secret"))).status).toBe(401);
  });

  it("a reused value never opens purge through the mail secret", async () => {
    process.env.CRON_SECRET = "same-value";
    process.env.MAIL_CRON_SECRET = "same-value";
    process.env.YULA_PURGE_ENABLED = "1";
    expect((await purgeGet(req("/api/purge", "same-value"))).status).toBe(401);
  });

  it("its own secret passes auth and still meets the WEB-162 switch (503 purge_disabled)", async () => {
    process.env.CRON_SECRET = "purge-own-secret";
    process.env.MAIL_CRON_SECRET = "mail-own-secret";
    const res = await purgeGet(req("/api/purge", "purge-own-secret"));
    expect(res.status).toBe(503);
    expect((await res.json()).reason).toBe("purge_disabled");
  });
});

describe("WEB-178 /api/mail secret modes", () => {
  it("new secret set: only MAIL_CRON_SECRET passes (CRON_SECRET is refused)", async () => {
    process.env.CRON_SECRET = "old-shared";
    process.env.MAIL_CRON_SECRET = "mail-own-secret";
    expect((await mailGet(req("/api/mail", "old-shared"))).status).toBe(401);
    expect((await mailGet(req("/api/mail"))).status).toBe(401);
    // auth passed: no mail DB configured, so the next gate answers
    const ok = await mailGet(req("/api/mail", "mail-own-secret"));
    expect(ok.status).toBe(503);
    expect((await ok.json()).reason).toBe("storage_unavailable");
  });

  it("new secret unset: transition, CRON_SECRET still works and nothing else does", async () => {
    process.env.CRON_SECRET = "old-shared";
    expect((await mailGet(req("/api/mail", "old-shared"))).status).toBe(503);
    expect((await mailGet(req("/api/mail", "wrong"))).status).toBe(401);
  });

  it("neither secret set: refuses", async () => {
    expect((await mailGet(req("/api/mail", "anything"))).status).toBe(401);
  });
});

describe("WEB-178 scheduler picks the right secret", () => {
  const ok = () => Promise.resolve(new Response("{}", { status: 200 }));
  const sent = (f: ReturnType<typeof vi.fn>) =>
    ((f.mock.calls[0] as unknown as [URL, RequestInit])[1].headers as Record<string, string>).authorization;

  it("mail prefers MAIL_CRON_SECRET, falls back to CRON_SECRET; purge always CRON_SECRET", async () => {
    const base = { URL: "https://example.test", CRON_SECRET: "old" };
    let f = vi.fn(ok);
    await callCronRoute("/api/mail", { ...base, MAIL_CRON_SECRET: "new" }, f as unknown as typeof fetch);
    expect(sent(f)).toBe("Bearer new");
    f = vi.fn(ok);
    await callCronRoute("/api/mail", base, f as unknown as typeof fetch);
    expect(sent(f)).toBe("Bearer old");
    f = vi.fn(ok);
    await callCronRoute("/api/purge", { ...base, MAIL_CRON_SECRET: "new" }, f as unknown as typeof fetch);
    expect(sent(f)).toBe("Bearer old");
  });
});
