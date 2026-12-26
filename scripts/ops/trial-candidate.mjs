#!/usr/bin/env node
/**
 * YL-110: fills a THROWAWAY checkout with made-up facts of the day of the move, so that the real production build and its
 * proof can be tried with the forms on before that day. Used by .github/workflows/proof-run.yml, kind "trial".
 *   node scripts/ops/trial-candidate.mjs <checkout>
 *   node scripts/ops/trial-candidate.mjs <checkout> --first-move   the other version: forms closed, only the day of the move (kind "trial-first-move")
 * It writes over what the checkout already holds, commits it there and calls that commit main, because the build and the
 * proof ask for both. So it works only on a runner or below the temporary folder, and never on a linked worktree: that would
 * move the main of a real clone. Nothing here is a real value, and nothing it makes can be deployed (no token, no signature).
 */
import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const DAY = /(: *)(?:null|"\d{4}-\d\d-\d\d")/g;

const VARS = /("vars": \{\n)[\s\S]*?(\s*"LIFEOS_DEMO_ENABLED")/;
const withVars = (lines) => (_, open, rest) => `${open}${lines}${rest.replace(/^\n+/, "")}`;
const HOST_DAY = /HOST_MOVE_DAY: string \| null = [^;]+;/;
const NOTICE = [/PRIVACY_NOTICE_LIVE: boolean = \w+;/, /NEXT_NOTICE_VERSION: string \| null = [^;]+;/];

/** The first move: the day of the move, and nothing else that is not on main already. `lines`: the one setting that is on. */
export const firstMoveFacts = ({ day, lines }) => ({
  "wrangler.production.jsonc": [[VARS, withVars(lines)]],
  "src/data/privacy-notice-switch.ts": [[NOTICE[0], () => "PRIVACY_NOTICE_LIVE: boolean = false;"], [NOTICE[1], () => "NEXT_NOTICE_VERSION: string | null = null;"]],
  "src/data/host-move.ts": [[HOST_DAY, () => `HOST_MOVE_DAY: string | null = "${day}";`]],
});

/** File -> the places that are filled in, `[pattern, text or function]`. `day` is today, `from` the first day of the new terms. */
export const facts = ({ day, from, locales, lines }) => ({
  "wrangler.production.jsonc": [[VARS, withVars(lines)]],
  "src/data/host-move.ts": [[HOST_DAY, () => "HOST_MOVE_DAY: string | null = null;"]], // The next notice names the host by itself.
  "src/data/privacy-notice-switch.ts": [
    [NOTICE[0], () => "PRIVACY_NOTICE_LIVE: boolean = true;"],
    [NOTICE[1], () => `NEXT_NOTICE_VERSION: string | null = "${day}";`],
  ],
  "src/data/legal-steps.ts": [[/LEGAL_TEXT_DAY: string \| null = [^;]+;/, () => `LEGAL_TEXT_DAY: string | null = "${day}";`]],
  "src/data/legal-recipients.ts": [
    [/LEGAL_RECIPIENTS: LegalRecipients = \{[^}]*\};/, (s) => s.replace(DAY, `$1"${day}"`)],
    [/LEGAL_COMPANIES: LegalCompanies = \{[^}]*\};/, () => 'LEGAL_COMPANIES: LegalCompanies = { mailSender: "ireland", mailbox: "ireland" };'],
  ],
  "src/data/legal-places.ts": [[/= \{ line1: (?:null|\{[^{}]*\}) \};/, () => `= { line1: { ${locales.map((l) => `${l}: "Example"`).join(", ")} } };`]],
  "src/data/terms-starts.ts": [[/TERMS_STARTS: readonly TermsStart\[\] = \[[^\]]*\];/, () => `TERMS_STARTS: readonly TermsStart[] = [{ day: "${day}", told: "${day}", from: "${from}" }];`]],
  "src/data/mail-provider-switch.ts": [[/MAIL_PROVIDER: MailProvider = "\w+";/, () => 'MAIL_PROVIDER: MailProvider = "google";']],
});

/**
 * Why this checkout is not one to fill in; empty = it is.
 * @param {string} root
 * @param {Record<string, string | undefined>} [env]
 */
export function refusals(root, env = process.env) {
  if (!lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) return ["there is no such folder"];
  const out = [];
  const inside = path.relative(realpathSync(tmpdir()), realpathSync(root));
  if (env.GITHUB_ACTIONS !== "true" && (!inside || inside.startsWith("..") || path.isAbsolute(inside))) out.push("not on a runner and not below the temporary folder");
  if (!lstatSync(path.join(root, ".git"), { throwIfNoEntry: false })?.isDirectory()) out.push("not a clone of its own (a linked worktree shares its main with others)");
  return out;
}

/**
 * Fills in, commits, and calls the commit main. Returns the commit.
 * @param {string} root
 * @param {Date} [now]
 * @param {"full" | "first move"} [kind]
 */
export async function fill(root, now = new Date(), kind = "full") {
  const first = kind === "first move";
  const at = (f) => path.join(root, f);
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
  const git = (...args) => execFileSync("git", ["-c", "user.name=trial", "-c", "user.email=trial@example.test", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { cwd: root, env, encoding: "utf8" }).trim();
  if (git("status", "--porcelain")) throw new Error("the checkout is not clean");
  const { SETTINGS, firstMoveDay } = await import(pathToFileURL(at("scripts/ops/cut-over-list.mjs")).href);
  const iso = (days) => new Date(now.getTime() + days * 86400000).toISOString().slice(0, 10);
  const locales = /SUPPORTED_LOCALES\s*=\s*\[([^\]]*)\]/.exec(readFileSync(at("src/i18n/locales.ts"), "utf8"))[1].match(/"[^"]+"/g);
  const lines = SETTINGS.filter((r) => r.place === "file" && (!first || firstMoveDay(r) === "1")).map((r) => `    "${r.name}": "${r.day}",\n`).join("");
  for (const [file, places] of Object.entries(first ? firstMoveFacts({ day: iso(0), lines }) : facts({ day: iso(0), from: iso(40), locales, lines }))) {
    let text = readFileSync(at(file), "utf8");
    for (const [pattern, to] of places) {
      if (!pattern.test(text)) throw new Error(`${file}: the place to fill in is not found`);
      text = text.replace(pattern, to);
    }
    writeFileSync(at(file), text);
  }
  git("commit", "-q", "--allow-empty", "-a", "-m", "made-up candidate, this machine only");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  return git("rev-parse", "HEAD");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  const root = path.resolve(process.argv[2] ?? "");
  const flag = process.argv[3];
  const no = process.argv.length === 3 || (process.argv.length === 4 && flag === "--first-move") ? refusals(root) : ["usage: node scripts/ops/trial-candidate.mjs <checkout> [--first-move]"];
  for (const p of no) console.error(`  x ${p}`);
  if (no.length) process.exit(2);
  console.log(`FILLED IN, MADE UP · ${await fill(root, new Date(), flag ? "first move" : "full")}${flag ? " · FIRST MOVE" : ""} · this commit exists only here`);
}
