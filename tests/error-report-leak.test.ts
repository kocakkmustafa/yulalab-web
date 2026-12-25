import "./helpers/sender-sendgrid";
import { generateKeyPairSync, sign } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { format } from "node:util";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { APPROVED_MAIL_IDENTITY, MAIL_IDENTITY_ENV } from "@/server/mail-identity";
import { FAKE_TEMPLATE_IDS } from "./helpers/fake-template-ids";
import { linkOf } from "./helpers/request-link";

// Visibly made up, in the shape of a browser session token (32 hex characters).
const SESSION = "deadbeef".repeat(4);

/**
 * YL-078: made-up personal data goes into every API route (body, query, headers) and comes back
 * inside the error the database throws (message, cause, detail, name, code). Everything the process
 * writes is collected and must hold none of it.
 */
const PERSON = {
  mail: "leak.person@example.com",
  name: "Zeynep Leakperson",
  message: "my private leak message",
  token: "c0ffee".repeat(10) + "beef",
  ip: "203.0.113.77",
  agent: "LeakBrowser/9.9",
};
const SECRET = "leak-test-secret-not-a-real-one";
const ROOT = path.resolve(import.meta.dirname, "..");

/** What pg does for a refused row, and worse: the text sits in every property a log could pick. */
function hostileError(): Error {
  const text = Object.values(PERSON).join(" | ");
  const cause = Object.assign(new Error(`cause: ${text}`), { detail: text });
  return Object.assign(new Error(`Failing row contains (${text})`, { cause }), {
    name: PERSON.name,
    code: PERSON.mail,
    detail: `Failing row contains (${text})`,
    client: { user: PERSON.mail },
  });
}

vi.mock("@/server/db", () => {
  const fail = async () => { throw hostileError(); };
  return { isDatabaseConfigured: () => true, validateDatabaseRoleConfiguration: () => ({ ready: true }), getPool: () => ({ query: fail, connect: fail }) };
});

let written: string[];
beforeEach(async () => {
  vi.resetModules();
  (await import("@/server/mail-templates")).setTemplateIdOverrides(FAKE_TEMPLATE_IDS);
  written = [];
  const keep = (...args: unknown[]) => void written.push(format(...args));
  vi.stubGlobal("console", { ...console, error: keep, warn: keep, log: keep, info: keep, debug: keep, trace: keep });
  for (const stream of [process.stdout, process.stderr]) {
    vi.spyOn(stream, "write").mockImplementation((chunk) => { written.push(String(chunk)); return true; });
  }
  const env = {
    ...FAKE_TEMPLATE_IDS,
    NODE_ENV: "production", ERROR_REPORTS_ENABLED: "1", NEXT_PUBLIC_SITE_URL: "https://yulalab.com",
    LEADS_ENABLED: "1", NEXT_PUBLIC_ATTRIBUTION_ENABLED: "1", ATTRIBUTION_SECRET: SECRET, YULA_PURGE_ENABLED: "1", SENDGRID_API_KEY: SECRET,
    NEXT_PUBLIC_FIELD_SPEED_ENABLED: "1", YULA_BUILD_SHA: "a1".repeat(20),
    CRON_SECRET: SECRET, MAIL_CRON_SECRET: "", YULA_HEALTH_SECRET: SECRET, DATA_REQUEST_COMPLETION_SECRET: SECRET,
    DATA_REQUEST_COMPLETION_EXPIRES_AT: "2099-01-01T00:00:00Z",
    DATA_REQUEST_TOKEN_CURRENT_KEY_ID: "test-key-1", DATA_REQUEST_TOKEN_CURRENT_SECRET: "ab".repeat(32),
    [MAIL_IDENTITY_ENV.fromEmail]: APPROVED_MAIL_IDENTITY.fromEmail,
    [MAIL_IDENTITY_ENV.fromName]: APPROVED_MAIL_IDENTITY.fromName,
    [MAIL_IDENTITY_ENV.replyToEmail]: APPROVED_MAIL_IDENTITY.replyToEmail,
  };
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function expectNoLeak() {
  const all = written.join("\n");
  for (const [field, value] of Object.entries(PERSON)) expect(all, `${field} was written`).not.toContain(value);
  expect(all).not.toContain(SECRET);
}
/** `.each` titles and failures must not depend on the stubbed console. */
const reports = () => written.filter((line) => line.startsWith("{")).map((line) => JSON.parse(line));

const files = (dir: string, match: RegExp) =>
  readdirSync(path.join(ROOT, dir), { recursive: true, encoding: "utf8" }).filter((f) => match.test(f)).map((f) => `${dir}/${f}`);
const ROUTE_FILES = files("src/app", /(^|\/)route\.ts$/);
const patternOf = (file: string) => file.replace(/^src\/app/, "").replace(/\/(route\.ts|page\.tsx)$/, "") || "/";

const lead = { name: PERSON.name, email: PERSON.mail, message: PERSON.message, intent: "product", locale: "en", consent: true };
/** Accepted bodies, so that the request really reaches the database, and the fixed line each failure must write. */
const REACHES: Record<string, { bodies: unknown[]; line: string }> = {
  "/api/mail/events": {
    bodies: [[{ email: PERSON.mail, reason: PERSON.message, event: "delivered", yulalab_outbox_id: "7b1f8a52-0c1d-4e57-9a43-0f3c1f6f2a11", yulalab_send: "2026-12-22 10:00:00.5+00" }]],
    line: "mail events could not be recorded",
  },
  "/api/leads": { bodies: [lead], line: "lead write failed" },
  "/api/data-request": { bodies: [{ email: PERSON.mail, requestType: "delete", locale: "en" }, { token: linkOf(PERSON.token, "ab".repeat(32)) }], line: "data request write failed" },
  "/api/data-request/complete": {
    bodies: [{ requestId: "7b1f8a52-0c1d-4e57-9a43-0f3c1f6f2a11", assignedTo: "staff-1", product: null }], line: "data request completion failed",
  },
  "/api/events": {
    bodies: [{ v: 1, event: "product_view", locale: "tr", page: "/projects/lifeos", product: "lifeos", session: SESSION }],
    line: "attribution write failed",
  },
  "/api/field-speed": {
    bodies: [{ v: 1, release: "a1".repeat(20), device: "phone", page: "home", lcp: 1300, inp: 190, cls: 8 }], line: "field speed write failed",
  },
  "/api/mail": { bodies: [], line: "mail drain" },
  "/api/mail/timers": { bodies: [{ heartbeat: { kind: "none" }, backupWatch: { kind: "none" } }], line: "timer answers could not be recorded" },
  "/api/purge": { bodies: [], line: "outbox purge failed" },
};

/** The mail provider signs its events; every body sent here carries a valid signature of this made-up key. */
const providerKey = generateKeyPairSync("ec", { namedCurve: "P-256" });
function signedByProvider(body: string): Record<string, string> {
  const at = String(Math.floor(Date.now() / 1000));
  vi.stubEnv("STAFF_NOTICE_ENABLED", "1");
  vi.stubEnv("STAFF_NOTICE_TO", PERSON.mail);
  vi.stubEnv("MAIL_EVENTS_PUBLIC_KEY", providerKey.publicKey.export({ format: "der", type: "spki" }).toString("base64"));
  return {
    "x-twilio-email-event-webhook-timestamp": at,
    "x-twilio-email-event-webhook-signature": sign("sha256", Buffer.from(`${at}${body}`), providerKey.privateKey).toString("base64"),
  };
}

/** Next.js for an uncaught error: its own logger prints it, then the hook is called with the real address. */
async function uncaught(error: unknown, url: string, routePath: string) {
  const { error: nextLog } = await import("next/dist/build/output/log");
  const { onRequestError } = await import("@/instrumentation");
  nextLog(error);
  await onRequestError(error, { path: url, method: "GET", headers: { "user-agent": PERSON.agent } },
    { routerKind: "App Router", routePath, routeType: "render", revalidateReason: undefined } as never);
}

/** `guarded` false: without the console guard, so a raw error in a log line shows as it is. */
async function callEverything(file: string, bodies: unknown[], guarded = false) {
  if (guarded) (await import("@/instrumentation")).register();
  const route = (await import(path.join(ROOT, file))) as Record<string, unknown>;
  const { resetRateLimit } = await import("@/server/rate-limit");
  const url = `https://yulalab.com${patternOf(file)}?email=${PERSON.mail}&token=${PERSON.token}&name=${PERSON.name}`;
  for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]) {
    const handler = route[method];
    if (typeof handler !== "function") continue;
    for (const body of method === "POST" ? [...bodies, PERSON, PERSON.message] : [undefined]) {
      resetRateLimit();
      const text = body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body);
      const request = new Request(url, {
        method,
        headers: {
          "content-type": "application/json", origin: "https://yulalab.com", "sec-fetch-site": "same-origin", authorization: `Bearer ${SECRET}`,
          "x-forwarded-for": PERSON.ip, "cf-connecting-ip": PERSON.ip, "user-agent": PERSON.agent, cookie: `s=${PERSON.token}; yula_count_visits=yes; yula_count_speed=yes`,
          ...(patternOf(file) === "/api/mail/events" && text !== undefined ? signedByProvider(text) : {}),
        },
        ...(text === undefined ? {} : { body: text }),
      });
      try {
        await handler(request, { params: Promise.resolve({ locale: "en" }) });
      } catch (error) {
        expect(guarded, "no route lets an error escape").toBe(true);
        await uncaught(error, url, patternOf(file));
      }
    }
  }
}

describe("no personal data in anything the server writes", () => {
  it("knows every route that reaches the database", () => {
    // `count((`: with the login for counting (src/server/tally.ts).
    const withDatabase = ROUTE_FILES.filter((f) => /getPool\(|\bcount\(\(/.test(readFileSync(path.join(ROOT, f), "utf8"))).map(patternOf);
    expect(withDatabase.filter((r) => r !== "/api/health/deep" && r !== "/api/health/jobs").sort()).toEqual(Object.keys(REACHES).sort());
  });

  for (const file of ROUTE_FILES) {
    const pattern = patternOf(file);
    it(`${pattern}: a failing database, personal data in body, query, headers and error`, async () => {
      await callEverything(file, REACHES[pattern]?.bodies ?? []);
      expectNoLeak();
      // Not vacuous: the request got as far as the failure and was logged.
      if (REACHES[pattern]) expect(written.join("\n")).toContain(REACHES[pattern].line);
      if (REACHES[pattern]) expect(reports()).toContainEqual(expect.objectContaining({ class: "unknown", route: pattern }));
    });

    it(`${pattern}: the same with the form checks on and the console guard installed`, async () => {
      vi.stubEnv("REQUEST_GATE_ENABLED", "1");
      vi.stubEnv("ALTCHA_ENABLED", "1");
      await callEverything(file, REACHES[pattern]?.bodies ?? [], true);
      expectNoLeak();
    });
  }

  it.each(["/api/leads", "/api/data-request"])("%s: a form check that cannot reach the database is reported", async (pattern) => {
    vi.stubEnv("REQUEST_GATE_ENABLED", "1");
    await callEverything(`src/app${pattern}/route.ts`, REACHES[pattern].bodies);
    expectNoLeak();
    expect(reports()).toContainEqual(expect.objectContaining({ class: "intake_check_down", route: pattern }));
  });

  it.each(["/[locale]/page", "/[locale]/[...rest]/page", "/[locale]/data-request/verify/route"])(
    "error page of %s: the framework's own line and the report are both clean", async (routePath) => {
      (await import("@/instrumentation")).register();
      await uncaught(hostileError(), `/en/x?token=${PERSON.token}`, routePath);
      expect(written).toHaveLength(2);
      expect(written[0]).toContain("[other, details withheld]");
      expect(reports()).toEqual([expect.objectContaining({ class: "unknown", route: routePath.replace(/\/(page|route)$/, "") })]);
      expectNoLeak();
    });

  it("an uncaught exception or rejection prints no details either", async () => {
    (await import("@/instrumentation")).register();
    const { error: nextLog } = await import("next/dist/build/output/log");
    nextLog("uncaughtException: ", hostileError());
    nextLog("unhandledRejection:", { reason: hostileError() });
    expect(written).toHaveLength(2);
    expectNoLeak();
  });
});

/** Behaviour above reaches the common failures; this reads every log call in the source and allows only known-safe forms. */
describe("every log call holds fixed text or a checked value", () => {
  const SAFE_CALLS = new Set(["errorName", "sqlState", "classifyError", "redactWriteFailure", "routePattern"]);
  /** Read by hand: numbers of deleted rows, fixed names and words of the timer watch, fixed route paths, fixed reasons, names of settings, HTTP status numbers, the build commit and the clock. */
  const REVIEWED: Record<string, string[]> = {
    "netlify/lib/call-cron-route.ts": ["path", "missing", "res.status"],
    "src/app/api/purge/route.ts": ["gate.deleted", "gate.salts", "gate.overdue", "gate.remaining"],
    "src/server/altcha.ts": ["reason"],
    "src/server/intake-switches.ts": ["name"],
    "src/server/tally.ts": ["reason"],
    "src/server/error-report.ts": ["/^[0-9a-f]{40}$/.test(sha) ? sha : null", "new Date().toISOString()"],
    "workers/mail-trigger/src/index.ts": ["outcome.reason", "outcome.status", "timer", "outcome.github[timer]", "outcome.words[timer]"],
    "workers/purge/src/index.ts": ["missing", "outcome"], // `missing`: names of our own steps, letters only
  };

  function unsafe(file: string, source: string): string[] {
    const found: string[] = [];
    const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
    const check = (node: ts.Node): void => {
      if (ts.isStringLiteralLike(node) || REVIEWED[file]?.includes(node.getText())) return;
      if (ts.isTemplateExpression(node)) return node.templateSpans.forEach((span) => check(span.expression));
      if (ts.isConditionalExpression(node)) return [node.whenTrue, node.whenFalse].forEach(check);
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) return [node.left, node.right].forEach(check);
      if (ts.isObjectLiteralExpression(node)) return node.properties.forEach((p) => (ts.isPropertyAssignment(p) ? check(p.initializer) : void found.push(`${file}: ${p.getText()}`)));
      if (ts.isCallExpression(node)) {
        if (SAFE_CALLS.has(node.expression.getText())) return;
        if (node.expression.getText() === "JSON.stringify") return node.arguments.forEach(check);
      }
      found.push(`${file}: ${node.getText()}`);
    };
    const visit = (node: ts.Node): void => {
      // `console` may appear only as `console.<method>(...)`: an alias or a wrapper would escape this test.
      if (ts.isIdentifier(node) && node.text === "console") {
        const call = node.parent.parent;
        if (ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node && ts.isCallExpression(call) && call.expression === node.parent) call.arguments.forEach(check);
        else found.push(`${file}: ${node.parent.getText()}`);
      }
      if (ts.isPropertyAccessExpression(node) && /^process\.std(out|err)$/.test(node.getText())) found.push(`${file}: ${node.getText()}`);
      ts.forEachChild(node, visit);
    };
    visit(tree);
    return found;
  }

  it.each([
    "console.error(error)", 'console.warn("x", err.message)', "console.log(`x ${failure}`)", 'console.error("x", error instanceof Error ? error.name : "")',
    "console.log({ a: request })", "globalThis.console.error(x)", "const { error } = console", "process.stdout.write(x)", 'console.error("x" + failure)',
  ])("refuses %s", (call) => {
    expect(unsafe("x.ts", call)).not.toEqual([]);
  });

  it("src, netlify and workers are clean", () => {
    expect(unsafe("x.ts", 'console.error("lead failed", errorName(error), sqlState(error) ?? "no-code")')).toEqual([]);
    const found = ["src", "netlify", "workers"].flatMap((dir) => files(dir, /\.tsx?$/))
      .flatMap((file) => unsafe(file, readFileSync(path.join(ROOT, file), "utf8")));
    // The guard itself takes the console as its default argument.
    expect(found).toEqual(["src/server/error-report.ts: target: Console = console"]);
  });
});
