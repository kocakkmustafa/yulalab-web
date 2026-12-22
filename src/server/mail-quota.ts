/**
 * The mail provider's quota as configuration (YL-062a). OFF by default, and no number here is the provider's: the real
 * plan is not known yet (YL-014). Meaning, order of the mails and what is still missing: docs/operations/mail-quotas.md.
 *
 * A quota only ever tightens the fixed budgets of mail-admission.ts. Off, unknown or broken: exactly those budgets.
 */
export const MAIL_QUOTA_ENV = {
  enabled: "MAIL_QUOTA_ENABLED",
  /** Limits of the whole provider account, all products together. */
  hour: "MAIL_QUOTA_HOUR",
  day: "MAIL_QUOTA_DAY",
  month: "MAIL_QUOTA_MONTH",
  /** `2027-01:120`: counting runs since that month, and 120 mails had left in it before. See mail-quotas.md. */
  monthStart: "MAIL_QUOTA_MONTH_START",
  /** Part of every account limit kept for the other products on the account, 0 to 95. */
  otherProductsPercent: "MAIL_QUOTA_OTHER_PRODUCTS_PERCENT",
  /** Verification mails to one address per day. */
  recipientDay: "MAIL_QUOTA_RECIPIENT_DAY",
  /** Whose hour, day and month: the provider's, once known. */
  timeZone: "MAIL_QUOTA_TIME_ZONE",
} as const;

export const QUOTA_PERIODS = ["hour", "day", "month"] as const;
export type QuotaPeriod = (typeof QUOTA_PERIODS)[number];
const TIME_ZONES = ["UTC", "Europe/Istanbul"] as const;
/** Below this, the staff part cannot hold one note and one summary. */
export const MIN_OWN_SHARE = 5;
/** The intake stores up to 5 requests per address a day: a smaller limit would build a queue that never empties. */
export const MIN_RECIPIENT_DAY = 5;

/** A limit nobody has told us. Not zero (nothing may go) and not endless (everything may go). */
export type Limit = number | "unknown";

export type ActiveMailQuota = {
  state: "active";
  timeZone: (typeof TIME_ZONES)[number];
  /** The website's own part, the other products' part already taken off. */
  own: Record<QuotaPeriod, Limit>;
  recipientDay: Limit;
  /** What the provider had counted in `month` (YYYY-MM) before our own count began; null: nobody told us. */
  monthStart: { month: string; used: number } | null;
};
export type MailQuota =
  | ActiveMailQuota
  | { state: "off" }
  /** Switched on, but no limit is known: nothing to enforce. */
  | { state: "unknown" }
  /** Names of the variables at fault, never their values. Nothing of a broken configuration is applied. */
  | { state: "broken"; faults: string[] };

type Env = Record<string, string | undefined>;

export function readMailQuota(env: Env = process.env): MailQuota {
  const enabled = env[MAIL_QUOTA_ENV.enabled] ?? "";
  if (enabled === "" || enabled === "0") return { state: "off" };
  const faults = new Set<string>();
  if (enabled !== "1") faults.add(MAIL_QUOTA_ENV.enabled);

  const number = (name: string, min: number, max: number): Limit => {
    const text = env[name] ?? "";
    if (text === "" || text === "unknown") return "unknown";
    const value = /^\d{1,9}$/.test(text) ? Number(text) : NaN;
    if (value >= min && value <= max) return value;
    faults.add(name);
    return "unknown";
  };
  const account = {
    hour: number(MAIL_QUOTA_ENV.hour, 1, 999_999_999),
    day: number(MAIL_QUOTA_ENV.day, 1, 999_999_999),
    month: number(MAIL_QUOTA_ENV.month, 1, 999_999_999),
  };
  const recipientDay = number(MAIL_QUOTA_ENV.recipientDay, MIN_RECIPIENT_DAY, 999_999_999);
  const others = number(MAIL_QUOTA_ENV.otherProductsPercent, 0, 95);
  const zoneText = env[MAIL_QUOTA_ENV.timeZone] ?? "";
  const timeZone = TIME_ZONES.find((zone) => zone === zoneText);
  if (zoneText !== "" && !timeZone) faults.add(MAIL_QUOTA_ENV.timeZone);

  const startText = env[MAIL_QUOTA_ENV.monthStart] ?? "";
  const start = /^(20\d\d-(?:0[1-9]|1[0-2])):(\d{1,9})$/.exec(startText);
  // A starting figure belongs to a month limit; alone it is a limit somebody forgot.
  if (startText !== "" && (!start || account.month === "unknown")) faults.add(MAIL_QUOTA_ENV.monthStart);

  // A misspelt name would otherwise be a limit that silently does not exist.
  const names: string[] = Object.values(MAIL_QUOTA_ENV);
  for (const name of Object.keys(env)) if (name.startsWith("MAIL_QUOTA_") && !names.includes(name)) faults.add(name);

  const known = QUOTA_PERIODS.filter((period) => account[period] !== "unknown");
  known.forEach((period, i) => {
    // More in an hour than in a day, or in a day than in a month: two values are swapped.
    if (i && account[period] < account[known[i - 1]]) faults.add(MAIL_QUOTA_ENV[period]).add(MAIL_QUOTA_ENV[known[i - 1]]);
  });
  // A limit without its time zone, or an account limit without the others' part, is half a statement.
  if ((known.length || recipientDay !== "unknown") && !timeZone) faults.add(MAIL_QUOTA_ENV.timeZone);
  if (known.length && others === "unknown") faults.add(MAIL_QUOTA_ENV.otherProductsPercent);

  const own = { ...account };
  for (const period of known) {
    const share = Math.floor(((account[period] as number) * (100 - (others === "unknown" ? 0 : others))) / 100);
    if (share < MIN_OWN_SHARE) faults.add(MAIL_QUOTA_ENV[period]);
    own[period] = share;
  }
  if (faults.size) return { state: "broken", faults: [...faults] };
  if (!timeZone) return { state: "unknown" };
  return known.length || recipientDay !== "unknown"
    ? { state: "active", timeZone, own, recipientDay, monthStart: start && { month: start[1], used: Number(start[2]) } }
    : { state: "unknown" };
}

const LOG_EVERY_MS = 60_000;
let loggedAt = -Infinity;
/** At most one line a minute about a quota that is switched on and not applied. */
function logDue(): boolean {
  if (Date.now() - loggedAt < LOG_EVERY_MS) return false;
  loggedAt = Date.now();
  return true;
}

/** Fixed text only, so that nothing typed into a setting, not even a wrong name, can reach the log. */
function logFaults(faults: Set<string>): void {
  const known: string[] = Object.values(MAIL_QUOTA_ENV);
  console.error(`mail quota fault, no quota is applied, the fixed mail budgets stay. Check:${
    faults.has(MAIL_QUOTA_ENV.enabled) ? " MAIL_QUOTA_ENABLED" : ""}${
    faults.has(MAIL_QUOTA_ENV.hour) ? " MAIL_QUOTA_HOUR" : ""}${
    faults.has(MAIL_QUOTA_ENV.day) ? " MAIL_QUOTA_DAY" : ""}${
    faults.has(MAIL_QUOTA_ENV.month) ? " MAIL_QUOTA_MONTH" : ""}${
    faults.has(MAIL_QUOTA_ENV.monthStart) ? " MAIL_QUOTA_MONTH_START" : ""}${
    faults.has(MAIL_QUOTA_ENV.otherProductsPercent) ? " MAIL_QUOTA_OTHER_PRODUCTS_PERCENT" : ""}${
    faults.has(MAIL_QUOTA_ENV.recipientDay) ? " MAIL_QUOTA_RECIPIENT_DAY" : ""}${
    faults.has(MAIL_QUOTA_ENV.timeZone) ? " MAIL_QUOTA_TIME_ZONE" : ""}${
    [...faults].some((name) => !known.includes(name)) ? " a misspelt MAIL_QUOTA_ name" : ""}`);
}

/** The quota to enforce, or null for "as without a quota". Broken, or on without a limit: logged, by name only, once a minute. */
export function activeMailQuota(env: Env = process.env): ActiveMailQuota | null {
  const quota = readMailQuota(env);
  if ((quota.state === "broken" || quota.state === "unknown") && logDue()) {
    if (quota.state === "broken") logFaults(new Set(quota.faults));
    else console.error("mail quota is on, but no limit is known; the fixed mail budgets stay");
  }
  return quota.state === "active" ? quota : null;
}

/** The month limit was refused for what the database says (acceptedMailQuota). */
export function logRefusedMonth(reason: "no table" | "not a whole month"): void {
  if (!logDue()) return;
  if (reason === "no table") {
    console.error("mail quota refused, the fixed mail budgets stay: MAIL_QUOTA_MONTH needs the hourly count (migration 0021)");
  } else {
    console.error("mail quota refused, the fixed mail budgets stay: this month was not counted from its first day; "
      + "enter MAIL_QUOTA_MONTH_START or set MAIL_QUOTA_MONTH next month");
  }
}

/** Test-only. */
export function resetMailQuotaLog(): void {
  loggedAt = -Infinity;
}
