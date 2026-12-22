/**
 * The switches of the two intake checks (YL-072b). `1` is on, `0` or empty is
 * off, anything else (`true`, ` 1`, a key pasted into the wrong field) is a
 * fault: somebody meant to switch a check on and it is not running. A fault
 * closes the forms (lead-surface.ts) instead of leaving them open without the
 * check, and is logged by NAME only, because the value may be a secret.
 */
const CHECK_SWITCHES = ["ALTCHA_ENABLED", "REQUEST_GATE_ENABLED"] as const;
export type CheckSwitch = (typeof CHECK_SWITCHES)[number];

type Env = Record<string, string | undefined>;

export function checkSwitch(name: CheckSwitch, env: Env = process.env): "on" | "off" | "invalid" {
  const value = env[name];
  if (value === "1") return "on";
  return value === undefined || value === "" || value === "0" ? "off" : "invalid";
}

const LOG_EVERY_MS = 60_000;
const loggedAt = new Map<CheckSwitch, number>();

/** Test-only. */
export function resetSwitchLog(): void {
  loggedAt.clear();
}

/**
 * Fixed text on purpose: the name of the switch, never its value. Once a minute
 * per process: the closed route is judged before any limiter, so a caller could
 * otherwise fill the log.
 */
export function logInvalidSwitch(name: CheckSwitch): void {
  const now = Date.now();
  if (now - (loggedAt.get(name) ?? -LOG_EVERY_MS) < LOG_EVERY_MS) return;
  loggedAt.set(name, now);
  console.error(`intake switch fault: ${name} must be 1, 0 or empty; the forms stay closed (503)`);
}

/** True when a check switch holds an unknown value; every such switch is logged (once a minute). */
export function checkSwitchFault(env: Env = process.env): boolean {
  const faults = CHECK_SWITCHES.filter((name) => checkSwitch(name, env) === "invalid");
  faults.forEach(logInvalidSwitch);
  return faults.length > 0;
}
