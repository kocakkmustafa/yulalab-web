/**
 * YL-078: error reports without personal data. docs/operations/error-reports.md.
 *
 * Three small pieces, all writing to the existing log only (no provider, no storage):
 *   - `reportError`: one line with exactly four values: a class from a fixed list, the release,
 *     the route PATTERN and the time. Off unless ERROR_REPORTS_ENABLED is exactly "1"; off
 *     writes nothing.
 *   - `errorName`: the only thing of a caught error the older one-line logs may still print.
 *   - `withholdErrorDetails`: Next.js prints an uncaught error whole (message, stack, cause and
 *     every property, which for a database error is the failing row). It offers no way to turn
 *     that off, so the console itself refuses objects. Installed by src/instrumentation.ts.
 *
 * No import on purpose: src/instrumentation.ts also loads this file in the edge runtime.
 */

export type ErrorClass =
  | "control"
  | "database_error"
  | "connection_failed"
  | "timeout"
  | "mail_provider"
  | "intake_check_down"
  | "code_error"
  | "unknown";

/** Every page and route of src/app (tests compare it with the directory), so a real address can never pass. */
const PAGES = [
  "", "/[...rest]", "/accessibility", "/consulting", "/contact", "/data-request/verify",
  "/delete-account/lifeos", "/delete-account/motion", "/lab", "/manifesto", "/motion/consent", "/notes",
  "/notes/[slug]", "/operating-system", "/page-not-found", "/press", "/privacy", "/privacy/braavolabs", "/privacy/burunfarki",
  "/privacy/lifeos", "/privacy/motion", "/projects", "/projects/[slug]", "/prototype/contact",
  "/prototype/projects", "/prototype/projects/[slug]", "/prototype/start", "/start", "/studio", "/support",
  "/terms", "/transparency", "/why-yula",
].map((page) => `/[locale]${page}`);
export const REPORT_ROUTES: ReadonlySet<string> = new Set([
  ...PAGES,
  "/api/challenge", "/api/data-request", "/api/data-request/complete", "/api/events", "/api/events/opt-out",
  "/api/field-speed", "/api/health", "/api/health/deep", "/api/health/jobs", "/api/leads", "/api/mail",
  "/api/mail/events", "/api/mail/timers", "/api/purge", "/rss.xml", "/rss/[locale]", "/version.json",
]);

const CODE_ERRORS = ["TypeError", "RangeError", "ReferenceError", "SyntaxError", "URIError", "EvalError"];
const TIMEOUTS = ["AbortError", "TimeoutError", "MailDrainTimeoutError", "LeadTransactionTimeoutError"];
const UNREACHABLE = new Set(["ECONNREFUSED", "ECONNRESET", "ENOTFOUND", "EAI_AGAIN", "ETIMEDOUT", "EHOSTUNREACH", "EPIPE"]);
/** pg, pg-pool and fetch give these no code. The text is only compared, never printed. */
const UNREACHABLE_MESSAGES = new Set([
  "Connection terminated", "Connection terminated unexpectedly", "Connection terminated due to connection timeout",
  "timeout exceeded when trying to connect", "fetch failed",
]);
/** `error` and `DatabaseError` are the two names pg uses for one class. */
const KNOWN_NAMES = new Set([
  ...CODE_ERRORS, ...TIMEOUTS, "Error", "AggregateError", "error", "DatabaseError",
  "DataRequestCapacityError", "DataRequestCommitUncertainError", "DataRequestTokenConfigurationError", "DataRequestTransactionError",
  "DataRequestUnauthorizedError", "LeadCommitUncertainError", "LeadTransactionError", "MailLeaseLostError",
  "MailProviderRejectionError", "MailTemplateError", "NoPlaceError", "OnceClaimUnavailableError", "RequestGateUnavailableError", "StorageCapExceededError",
]);

/** Thrown only by `raiseControlError` and `reportControlErrorAtStart`. */
class ControlError extends Error {}

/** A property of an unknown value; a getter or proxy that throws counts as absent. */
function read(value: unknown, key: "name" | "code" | "message"): unknown {
  try {
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined;
  } catch {
    return undefined;
  }
}

/** The error's name if it is on the fixed list, "other" if not (a name can be set to any text), "unknown" for a non-error. */
export function errorName(error: unknown): string {
  if (!(error instanceof Error)) return "unknown";
  const name = read(error, "name");
  return typeof name === "string" && KNOWN_NAMES.has(name) ? name : "other";
}

/** The SQLSTATE of a database error (all in use hold a digit, EPIPE and EPERM do not), or null: any other `code` could be free text. */
export function sqlState(error: unknown): string | null {
  const code = read(error, "code");
  return typeof code === "string" && /^(?=.*\d)[0-9A-Z]{5}$/.test(code) ? code : null;
}

/**
 * The database said no to a transaction whose COMMIT may already be on its way. Its other codes only say that the connection
 * ended there (08, 57P) or that the outcome is not known (40003): then nobody knows, and that is what the visitor is told.
 */
export function refusedByDatabase(error: unknown): boolean {
  const code = sqlState(error);
  return code !== null && !/^(08|57P|40003)/.test(code);
}

export function classifyError(error: unknown): ErrorClass {
  if (error instanceof ControlError) return "control";
  const name = errorName(error);
  const code = read(error, "code");
  if (TIMEOUTS.includes(name)) return "timeout";
  if (name === "MailProviderRejectionError") return "mail_provider";
  if (name === "RequestGateUnavailableError" || name === "OnceClaimUnavailableError") return "intake_check_down";
  const message = read(error, "message");
  if ((typeof code === "string" && UNREACHABLE.has(code)) || (typeof message === "string" && UNREACHABLE_MESSAGES.has(message))) return "connection_failed";
  if (sqlState(error)) return "database_error";
  return CODE_ERRORS.includes(name) ? "code_error" : "unknown";
}

/** Next.js names a route by its file ("/api/mail/route"); anything not on the list becomes "other". */
function routePattern(route: unknown): string {
  if (typeof route !== "string") return "other";
  const pattern = route.replace(/\/(?:page|route)$/, "");
  return REPORT_ROUTES.has(pattern) ? pattern : "other";
}

export function errorReportsEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.ERROR_REPORTS_ENABLED === "1";
}

/** One line per error, and never a throw: it runs inside other code's error handling. */
export function reportError(error: unknown, route: unknown): void {
  try {
    if (!errorReportsEnabled()) return;
    // next.config.mjs inlines this name at build (see buildSha in platform.ts, which needs node:net).
    const sha = process.env.YULA_BUILD_SHA ?? "";
    console.error(
      JSON.stringify({
        event: "server_error",
        class: classifyError(error),
        release: /^[0-9a-f]{40}$/.test(sha) ? sha : null,
        route: routePattern(route),
        time: new Date().toISOString(),
      }),
    );
  } catch {
    /* a report that fails must not change the answer */
  }
}

/** What may be printed of one console argument: text and numbers as they are, never an object. */
function printable(value: unknown): unknown {
  if (value === null || (typeof value !== "object" && typeof value !== "function")) return value;
  return value instanceof Error ? `[${errorName(value)}, details withheld]` : "[object withheld]";
}

const METHODS = ["error", "warn", "log", "info", "debug", "trace"] as const;
const INSTALLED = Symbol.for("yulalab.error-details-withheld");

/** Wraps the console once per process; calling it again changes nothing. */
export function withholdErrorDetails(target: Console = console): void {
  const marked = target as Console & { [INSTALLED]?: true };
  if (marked[INSTALLED]) return;
  marked[INSTALLED] = true;
  for (const method of METHODS) {
    const original = target[method].bind(target);
    target[method] = (...args: unknown[]) => original(...args.map(printable));
  }
}

/**
 * Raises one error on purpose, filled with made-up personal data, and hands it to the same hook
 * Next.js calls. Refused in every production build, whatever the switch says.
 */
export async function raiseControlError(
  hook: (error: unknown, request: { path: string; method: string; headers: Record<string, string> }, context: { routePath: string }) => unknown,
): Promise<void> {
  if (process.env.NODE_ENV === "production") throw new Error("the control error is refused in production");
  const person = "control.person@example.com";
  try {
    throw new ControlError(`control error for ${person}`, { cause: new Error(`token of ${person}`) });
  } catch (error) {
    await hook(
      error,
      { path: `/api/health?email=${person}`, method: "GET", headers: { "x-forwarded-for": "203.0.113.7" } },
      { routePath: "/api/health/route" },
    );
  }
}

/** At most this far ahead may the end of the control window lie. */
export const CONTROL_WINDOW_MS = 60 * 60 * 1000;

/**
 * The control error of a production server. There is no address that produces errors; instead every
 * server process raises one at its start, and only while ERROR_REPORTS_CONTROL_UNTIL holds a full UTC
 * time that lies ahead by at most an hour. Any other value does nothing, and nothing says so. The error
 * is made and caught here, so it can never stop a server, and reportError still needs its own switch.
 */
export function reportControlErrorAtStart(now: number = Date.now()): void {
  // The middleware runtime starts apart and would report a second time; `next build` starts servers of its own.
  if (process.env.NEXT_RUNTIME === "edge" || process.env.NEXT_PHASE === "phase-production-build") return;
  const until = process.env.ERROR_REPORTS_CONTROL_UNTIL ?? "";
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d)?Z$/.test(until)) return;
  const left = Date.parse(until) - now;
  if (!(left > 0 && left <= CONTROL_WINDOW_MS)) return;
  const person = "control.person@example.com";
  try {
    throw new ControlError(`control error for ${person}`, { cause: new Error(`token of ${person}`) });
  } catch (error) {
    reportError(error, null);
  }
}
