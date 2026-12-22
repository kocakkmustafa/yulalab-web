import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { format } from "node:util";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { APPROVED_MAIL_IDENTITY, MAIL_IDENTITY_ENV } from "@/server/mail-identity";
import { installFakeTemplateIds } from "./helpers/fake-template-ids";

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
  return { isDatabaseConfigured: () => true, getPool: () => ({ query: fail, connect: fail }) };
});
installFakeTemplateIds();

let written: string[];
beforeEach(() => {
  vi.resetModules();
  written = [];
  const keep = (...args: unknown[]) => void written.push(format(...args));
  vi.stubGlobal("console", { ...console, error: keep, warn: keep, log: keep, info: keep, debug: keep, trace: keep });
  for (const stream of [process.stdout, process.stderr]) {
    vi.spyOn(stream, "write").mockImplementation((chunk) => { written.push(String(chunk)); return true; });
  }
  const env = {
    NODE_ENV: "production", ERROR_REPORTS_ENABLED: "1", NEXT_PUBLIC_SITE_URL: "https://yulalab.com",
    LEADS_ENABLED: "1", ATTRIBUTION_SECRET: SECRET, YULA_PURGE_ENABLED: "1", SENDGRID_API_KEY: SECRET,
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
  "/api/leads": { bodies: [lead], line: "lead write failed" },
  "/api/data-request": { bodies: [{ email: PERSON.mail, requestType: "delete", locale: "en" }, { token: PERSON.token }], line: "data request" },
  "/api/data-request/complete": {
    bodies: [{ requestId: "7b1f8a52-0c1d-4e57-9a43-0f3c1f6f2a11", assignedTo: "staff-1", product: null }], line: "data request completion failed",
  },
  "/api/events": {
    bodies: [{ v: 1, event: "product_view", locale: "tr", page: "/projects/lifeos", product: "lifeos", session: "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6" }],
    line: "attribution write failed",
  },
  "/api/mail": { bodies: [], line: "mail drain" },
  "/api/purge": { bodies: [], line: "outbox purge failed" },
};

/** Next.js for an uncaught error: its own logger prints it, then the hook is called with the real address. */
async function uncaught(error: unknown, url: string, routePath: string) {
  const { error: nextLog } = await import("next/dist/build/output/log");
  const { onRequestError } = await import("@/instrumentation");
  nextLog(error);
  await onRequestError(error, { path: url, method: "GET", headers: { "user-agent": PERSON.agent } },
    { routerKind: "App Router", routePath, routeType: "render", revalidateReason: undefined } as never);
}

async function callEverything(file: string, bodies: unknown[]) {
  const { register } = await import("@/instrumentation");
  register();
  const route = (await import(path.join(ROOT, file))) as Record<string, unknown>;
  const { resetRateLimit } = await import("@/server/rate-limit");
  const url = `https://yulalab.com${patternOf(file)}?email=${PERSON.mail}&token=${PERSON.token}&name=${PERSON.name}`;
  for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]) {
    const handler = route[method];
    if (typeof handler !== "function") continue;
    for (const body of method === "POST" ? [...bodies, PERSON, PERSON.message] : [undefined]) {
      resetRateLimit();
      const request = new Request(url, {
        method,
        headers: {
          "content-type": "application/json", origin: "https://yulalab.com", authorization: `Bearer ${SECRET}`,
          "x-forwarded-for": PERSON.ip, "cf-connecting-ip": PERSON.ip, "user-agent": PERSON.agent, cookie: `s=${PERSON.token}`,
        },
        ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
      });
      try {
        await handler(request, { params: Promise.resolve({ locale: "en" }) });
      } catch (error) {
        await uncaught(error, url, patternOf(file));
      }
    }
  }
}

describe("no personal data in anything the server writes", () => {
  it("knows every route that reaches the database", () => {
    const withDatabase = ROUTE_FILES.filter((f) => readFileSync(path.join(ROOT, f), "utf8").includes("getPool(")).map(patternOf);
    expect(withDatabase.filter((r) => r !== "/api/health/deep").sort()).toEqual(Object.keys(REACHES).sort());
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

    it(`${pattern}: the same with the form checks switched on`, async () => {
      vi.stubEnv("REQUEST_GATE_ENABLED", "1");
      vi.stubEnv("ALTCHA_ENABLED", "1");
      await callEverything(file, REACHES[pattern]?.bodies ?? []);
      expectNoLeak();
    });
  }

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

/** Behaviour above reaches the common failures; this reads every remaining log call in the source. */
describe("no log call is given a raw error, request or input", () => {
  const SAFE_CALLS = new Set(["errorName", "sqlState", "classifyError", "redactWriteFailure"]);
  const RAW = /^(error|err|e|cause|request|req|body|raw|payload|headers|url|token|email|detail|message|stack)$/;

  function rawArguments(file: string, source: string): string[] {
    const found: string[] = [];
    const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
    const inspect = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && SAFE_CALLS.has(node.expression.text)) return;
      if (ts.isPropertyAssignment(node)) return inspect(node.initializer);
      if (ts.isIdentifier(node) && RAW.test(node.text)) found.push(`${file}: ${node.parent.getText()}`);
      ts.forEachChild(node, inspect);
    };
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.expression.getText() === "console") {
        node.arguments.forEach(inspect);
      }
      ts.forEachChild(node, visit);
    };
    visit(tree);
    return found;
  }

  it("finds the raw forms it is meant to find", () => {
    for (const call of ["console.error(error)", 'console.warn("x", err.message)', "console.log(`x ${error.cause}`)", 'console.error("x", error instanceof Error ? error.name : "")', "console.log({ a: request })"]) {
      expect(rawArguments("x.ts", call), call).not.toEqual([]);
    }
    expect(rawArguments("x.ts", 'console.error("lead failed", errorName(error))')).toEqual([]);
  });

  it("src, netlify and workers are clean", () => {
    const found = ["src", "netlify", "workers"].flatMap((dir) => files(dir, /\.tsx?$/))
      .flatMap((file) => rawArguments(file, readFileSync(path.join(ROOT, file), "utf8")));
    expect(found).toEqual([]);
  });
});
