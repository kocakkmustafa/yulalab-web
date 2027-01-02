/**
 * YL-083: the figures doc-check.mjs compares, the lists that stand in a document AND in the code, and the names that are
 * rightly not in this checkout. Adding a figure to a document: add a row here, or `--open` keeps showing it as not compared.
 */
import { OPENING } from "../cloudflare-profile.mjs";
import { SETTINGS } from "./cut-over-list.mjs";
import { TRIGGERS } from "./cut-over-triggers.mjs";

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const must = (value, what) => { if (value === undefined || value === null || Number.isNaN(value)) throw new Error(`doc-check: ${what} was not found in the code`); return value; };
/** `const NAME = 12 * 60;` of a file, worked out: digits, `*` and `_` only. */
const num = (file, name) => ({ read }) => {
  const text = must(new RegExp(`\\b(?:const|let)\\s+${name}\\s*=\\s*([\\d_* ]+);`).exec(read(file))?.[1], `${name} in ${file}`);
  return text.replace(/_/g, "").split("*").reduce((n, part) => n * Number(part), 1);
};
const over = (get, by) => (c) => get(c) / by;
const found = (file, re) => ({ read }) => must(re.exec(read(file))?.[1], `${re} in ${file}`);
const field = (file, name) => (c) => found(file, new RegExp(`\\b${name}:\\s*([\\d_* ]+)`))(c).replace(/[_ ]/g, "").split("*").reduce((n, p) => n * Number(p), 1);
const gate = (name) => found("src/server/request-gate.ts", new RegExp(`\\b${name}: \\{[^}]*limit: (\\d+)`));
const gap = (workflow, key) => (c) => found("scripts/ops/job-heartbeat.mjs", new RegExp(`workflow: "${esc(workflow)}",[^}]*\\b${key}: (\\d+)`))(c);
const pinned = (name) => ({ read }) => { const p = JSON.parse(read("package.json")); return must({ ...p.dependencies, ...p.devDependencies }[name], name).replace(/^[\^~]/, ""); };
const digits = (get, n) => (c) => get(c).split(".").slice(0, n).join(".");
const earliest = (file) => ({ read }) => [...read(file).matchAll(/"expiresAt": *"(\d{4}-\d\d-\d\d)"/g)].map((m) => m[1]).sort()[0];

const O = "docs/operations/";
const RUN = `${O}runbook.md`;
const INTAKE = `${O}intake-abuse-checks.md`;
const QUOTA = `${O}mail-quotas.md`;
const RECOVERY = `${O}mail-recovery.md`;
const ALARM = `${O}job-alarms.md`;
const PEOPLE = `${O}data-recipients-and-periods.md`;
const BACKUP = `${O}backup-restore.md`;
const CARD = `${O}cards/`;
const fact = (name, value, ...docs) => ({ name, value, docs });

const lease = over(num("src/server/mail-lease.ts", "DRAIN_LEASE_MS"), 1000);
const attempts = num("src/server/mail-admission.ts", "OUTBOX_MAX_ATTEMPTS");
const openDays = num("src/server/data-requests.ts", "VERIFIED_OPEN_REQUEST_MAX_DAYS");
const link = num("src/server/data-requests.ts", "VERIFICATION_WINDOW_HOURS");
const queue = num("src/server/data-requests.ts", "VERIFICATION_QUEUE_RETENTION_DAYS");
const margin = num("src/server/purge-request-gate.ts", "GATE_PURGE_MARGIN_MINUTES");
const proofYears = num("src/server/request-proof.ts", "REQUEST_PROOF_YEARS");
const mailDays = over(num("src/server/mail-count.ts", "MAIL_COUNT_RETENTION_HOURS"), 24);
const speedWeeks = over(num("src/server/field-speed.ts", "FIELD_SPEED_RETENTION_DAYS"), 7);
const mailGap = gap("mail-drain.yml", "maxGapMinutes");
const backupGap = (c) => gap("db-backup.yml", "maxSuccessAgeMinutes")(c) / 60;
const mailHold = over(num("scripts/ops/job-alarm.mjs", "MAIL_HOLD_MINUTES"), 60);
const repeatRed = over(num("scripts/ops/job-alarm.mjs", "REPEAT_RED_MINUTES"), 60);
const waiting = field("scripts/ops/job-alarm.mjs", "waiting");
// Claims only: a surface has its own, softer end date (registry-expiry.md) and is not a claim.
const claims = ({ read }) => JSON.parse(read("public/portfolio-registry.json")).products.flatMap((p) => p.claims.map((c) => c.expiresAt)).filter(Boolean).sort()[0];
const stores = earliest("scripts/release/store-manifest.json");
const security = found("public/.well-known/security.txt", /^Expires: (\d{4}-\d\d-\d\d)/m);
const altchaKey = num("src/server/altcha.ts", "MIN_KEY_BYTES");
const period = (name) => [`privacy period ${name}`, field("src/data/privacy-facts.ts", name), [PEOPLE, new RegExp(`\\| \`${name}\` \\| (\\d+) `)]];
const next = pinned("next");
const node = found("netlify.toml", /NODE_VERSION\s*=\s*"([\d.]+)"/);
const pnpm = ({ read }) => JSON.parse(read("package.json")).packageManager.split("@")[1].split("+")[0];

export const FACTS = [
  // Versions
  fact("Next.js, main number", digits(next, 1), ["README.md", /\*\*Next\.js (\d+)\*\*/], ["CLAUDE.md", /Next\.js (\d+)\)/], ["AGENTS.md", /Next\.js (\d+) \(App/]),
  fact("Next.js", next, ["README.md", /lint preset are pinned to (\d+\.\d+\.\d+)/], [`${O}middleware-form.md`, /for Next (\d+\.\d+\.\d+)/], [`${O}middleware-form.md`, /\| Next (\d+\.\d+\.\d+) \|/]),
  fact("Cloudflare adapter", pinned("@opennextjs/cloudflare"), [`${O}middleware-form.md`, /`@opennextjs\/cloudflare` (\d+\.\d+\.\d+) \(with/], ["docs/cloudflare-preview.md", /`@opennextjs\/cloudflare`? ?@?(\d+\.\d+\.\d+)/]),
  fact("Netlify adapter", pinned("@netlify/plugin-nextjs"), ["README.md", /Netlify adapter pinned\s+to (\d+\.\d+\.\d+)/]),
  fact("TypeScript, two numbers", found("pnpm-lock.yaml", /^ {2}typescript@(\d+\.\d+)/m), ["README.md", /TypeScript (\d+\.\d+)/]),
  fact("hour of the old deletion timer", ({ read }) => `${must(/schedule: *["']0 (\d+) \* \* \*["']/.exec(read("netlify/functions/purge-daily.ts"))?.[1], "schedule of purge-daily.ts").padStart(2, "0")}:00`, ["README.md", /\((\d\d:\d\d) UTC, `GET \/api\/purge`/]),
  fact("covered lines, percent", found("vitest.config.mts", /thresholds: \{ lines: (\d+)/), [`${O}acceptance-2.0.md`, /floor lines (\d+) \//]),
  fact("covered branches, percent", found("vitest.config.mts", /thresholds: \{ lines: \d+, branches: (\d+)/), [`${O}acceptance-2.0.md`, /floor lines \d+ \/ branches (\d+)/]),
  fact("next-intl", pinned("next-intl"), [`${O}middleware-form.md`, /next-intl (\d+\.\d+\.\d+)/]),
  fact("Node", node, ["README.md", /Build Node is pinned to (\d+\.\d+\.\d+)/]),
  fact("Node, two numbers", digits(node, 2), ["CLAUDE.md", /Node (\d+\.\d+) \(`netlify/]),
  fact("pnpm", pnpm, ["README.md", /and pnpm to (\d+\.\d+\.\d+)/]),
  fact("pnpm, two numbers", digits(pnpm, 2), ["CLAUDE.md", /pnpm (\d+\.\d+);/]),

  fact("parallel parts of the 3D run", ({ read }) => must(/^  w8-regression:[\s\S]*?shard: \[([\d, ]+)\]/m.exec(read(".github/workflows/ci.yml"))?.[1], "shards of w8-regression").split(",").length, ["CLAUDE.md", /(\d+) paralel shard/]),

  // Mail
  fact("mails a day", num("src/server/mail-admission.ts", "MAIL_RUN_LIMIT"), ["README.md", /budget is (\d+) new mail jobs/], [QUOTA, /\| (\d+) mails in 24 hours/]),
  fact("of them for our own notes", num("src/server/mail-admission.ts", "LEAD_MAIL_LIMIT"), ["README.md", /at most (\d+) of either budget/], [QUOTA, /24 hours: (\d+) staff/]),
  fact("of them for verification", (c) => num("src/server/mail-admission.ts", "MAIL_RUN_LIMIT")(c) - num("src/server/mail-admission.ts", "LEAD_MAIL_LIMIT")(c), ["README.md", /preserving\s+(\d+) pending places/], [QUOTA, /staff, (\d+) verification/]),
  fact("mail jobs of one lead", num("src/server/mail-admission.ts", "MAIL_JOBS_PER_LEAD"), ["README.md", /[Ll]ead costs (\w+) job/]),
  fact("mails of one run", num("src/server/mail-budget.ts", "DRAIN_BATCH_LIMIT"), ["README.md", /at most (\d+) mails per run/]),
  fact("attempts of a mail", attempts, [RECOVERY, /Rows past (\d+) attempts/], [RECOVERY, /at most (\d+) attempts in total/], [RECOVERY, /gives (\w+) new attempts/], [RECOVERY, /attempts >= (\d+)/], [`${O}mail-trigger.md`, /at most (\d+) attempts in total/], [QUOTA, /each up to (\d+) mails/], [`${CARD}mail-stuck.md`, /after (\d+) attempts/]),
  fact("first wait before a repeat, minutes", num("src/server/mail.ts", "VERIFICATION_RETRY_BASE_MINUTES"), [RECOVERY, /same link, after (\d+) min/]),
  fact("lock of a mail run, seconds", lease, [RECOVERY, /owner id, for (\d+) s by/], [RECOVERY, /blocks mail for (\d+) s at most/], [`${O}mail-trigger.md`, /longer than (\d+) s; the run/], [`${CARD}mail-stuck.md`, /for at most (\d+) seconds/]),
  fact("life of a queue row, days", queue, [QUOTA, /queue rows, which are deleted after (\d+) days/], [QUOTA, /older than (\d+) days it is purged unsent/], [RECOVERY, /at (\d+) days the mail/], [`${O}process-mails.md`, /at most (\d+) days\), and/]),
  fact("life of the mail count, days", mailDays, [QUOTA, /Rows older than (\d+) days are deleted/], [RUN, /`mailCounts`[^\n]*?Ömür (\d+) gün/]),
  fact("time limit of the mail count, ms", num("src/server/mail-count.ts", "COUNT_LIMIT_MS"), [QUOTA, /takes longer than (\d+) ms/]),
  fact("least own share of the mails", num("src/server/mail-quota.ts", "MIN_OWN_SHARE"), [QUOTA, /fewer than (\d+) mails left/]),
  fact("overdue staff notice, hours", num("src/server/mail.ts", "STAFF_NOTICE_OVERDUE_HOURS"), [`${O}staff-notice.md`, /not left after (\d+) hours/]),

  // Data requests, forms, counters
  fact("life of the link, hours", link, [QUOTA, /Its link lives (\d+) hours/], [RECOVERY, /same link and its (\d+) hours/], [`${O}process-mails.md`, /link is valid for (\d+) hours/], [`${O}process-mails.md`, /The (\d+) hours start/], [`${O}cut-over.md`, /confirmation mail ends after (\d+) hours/]),
  fact("open data request, days", openDays, [`${O}data-request-completion.md`, /for ever: (\d+) days after/], [`${O}data-request-proof.md`, /deleted open after (\d+) days/], [RUN, /açılışından (\d+) gün sonrasına/], [RUN, /açık veri talebi (\d+) gün yerine/], [RUN, /talep en çok (\d+) gün;/], [`${O}display-and-process-language.md`, /up to (\d+) days later/]),
  fact("proof of a closed request, years", proofYears, [`${O}data-request-completion.md`, /It stays for (\d+) years/], [RUN, /`requestProofs`[^\n]*?Ömür (\d+) yıl/]),
  fact("life of the speed count, weeks", speedWeeks, [`${O}field-speed.md`, /Lifetime: (\d+) weeks/], [RUN, /haftanın başından (\d+) hafta/]),
  fact("least speed measurements shown", num("src/server/field-speed.ts", "MIN_SAMPLE"), [RUN, /ve (\d+) ölçümün altında/]),
  fact("wait before a counter is deleted, minutes", margin, [PEOPLE, /purge run \((\d+) minutes after the end/], [INTAKE, /deletes a count or proof (\d+) minutes/], [INTAKE, /clock and kept (\d+) minutes/], [RUN, /bitişinden (\d+) dakika sonra/]),
  fact("robot check valid, minutes", over(num("src/server/altcha.ts", "ALTCHA_TTL_SECONDS"), 60), [INTAKE, /bound to the form, (\d+) minutes/], [INTAKE, /allows \((\d+) minutes ahead/], [PEOPLE, /task is valid for (\d+) minutes/]),
  fact("used robot proof, minutes", (c) => (num("src/server/altcha.ts", "ALTCHA_TTL_SECONDS")(c) + num("src/server/altcha.ts", "REPLAY_GRACE_SECONDS")(c)) / 60, [INTAKE, /valid for about (\d+) minutes/]),
  fact("robot check key, bytes", altchaKey, [INTAKE, /a key of (\d+) bytes/], [RUN, /`ALTCHA_HMAC_KEY` \(en az (\d+) bayt/], [`${CARD}key-leaked.md`, /at least (\d+) bytes/]),
  fact("form text, bytes", num("src/app/api/leads/route.ts", "MAX_BODY_BYTES"), [INTAKE, /Body cap \| ([\d,]+) bytes/]),
  fact("data request, bytes", num("src/app/api/data-request/route.ts", "MAX_BODY_BYTES"), [INTAKE, /413 \| ([\d,]+) bytes, 413 \| no body/]),
  fact("event, bytes", num("src/app/api/events/route.ts", "MAX_BODY_BYTES"), [INTAKE, /no body \| ([\d,]+) bytes, 413/]),
  fact("closing call, bytes", num("src/app/api/data-request/complete/route.ts", "MAX_BODY_BYTES"), [INTAKE, /secret, (\d+)-byte body/], [`${O}data-request-completion.md`, /or over (\d+) bytes/]),
  fact("slow body, seconds", over(num("src/server/http.ts", "BODY_READ_TIMEOUT_MS"), 1000), [INTAKE, /cut after (\d+) s, 408/]),
  fact("requests a minute in memory", num("src/server/rate-limit.ts", "MAX_PER_WINDOW"), [INTAKE, /memory \| (\d+) a minute/]),
  fact("leads per address and hour", gate("leadIpHour"), [INTAKE, /_ENABLED=1`\) \| (\d+) an hour/]),
  fact("leads per address and day", gate("leadIpDay"), [INTAKE, /_ENABLED=1`\) \| \d+ an hour, (\d+) a day/]),
  fact("data requests per address and hour", gate("dataRequestIpHour"), [INTAKE, /_ENABLED=1`\) \| [^|]*\| (\d+) an hour/]),
  fact("data requests per address and day", gate("dataRequestIpDay"), [INTAKE, /_ENABLED=1`\) \| [^|]*\| \d+ an hour, (\d+) a day/]),
  fact("leads per /56", gate("leadHomeDay"), [INTAKE, /same switch\) \| (\d+) and/]),
  fact("leads per /48", gate("leadSiteDay"), [INTAKE, /same switch\) \| \d+ and (\d+) a day/]),
  fact("data requests per /56", gate("dataRequestHomeDay"), [INTAKE, /same switch\) \| [^|]*\| (\d+) and/]),
  fact("data requests per /48", gate("dataRequestSiteDay"), [INTAKE, /same switch\) \| [^|]*\| \d+ and (\d+) a day/]),
  fact("leads without address, hour", gate("leadAnonHour"), [INTAKE, /one shared counter: (\d+) an hour/]),
  fact("leads without address, day", gate("leadAnonDay"), [INTAKE, /one shared counter: \d+ an hour, (\d+) a day/]),
  fact("data requests without address, hour", gate("dataRequestAnonHour"), [INTAKE, /\| shared: (\d+) an hour/]),
  fact("data requests without address, day", gate("dataRequestAnonDay"), [INTAKE, /\| shared: \d+ an hour, (\d+) a day/]),
  fact("leads a day", num("src/server/mail-admission.ts", "LEAD_DAILY_ROW_CAP"), [INTAKE, /Overall ceiling \| (\d+) a day/]),
  fact("data requests a day", num("src/server/mail-admission.ts", "DATA_REQUEST_DAILY_ROW_CAP"), [INTAKE, /Overall ceiling \| [^|]*\| (\d+) a day/]),
  ...["contactDays", "queueDays", "deliveredHours", "requestDays", "openRequestDays", "requestProofYears", "linkHours", "eventDays", "limitHours", "proofMinutes", "memorySeconds", "speedWeeks", "backupDays"].map((n) => fact(...period(n))),

  // Alarms, health, backup
  fact("a mail waits, minutes", waiting, [ALARM, /a mail waits \| more than (\d+) min/], [ALARM, /mail that waits (\d+) minutes/], [ALARM, /wait longer than (\d+) minutes/]),
  fact("a put-off mail waits, hours", over(field("scripts/ops/job-alarm.mjs", "summary"), 60), [ALARM, /free place\) \| more than (\d+) h/]),
  fact("a row past its date, hours", over(field("scripts/ops/job-alarm.mjs", "overdue"), 60), [ALARM, /still there \| more than (\d+) h/], [`${CARD}purge-stopped.md`, /more than (\d+) hours/]),
  fact("quiet time before an alarm closes, minutes", num("scripts/ops/job-alarm.mjs", "HOLD_MINUTES"), [ALARM, /well for (\d+) minutes/]),
  fact("the same for mail, hours", mailHold, [ALARM, /\(mail: (\d+) hours/], [ALARM, /closes only after (\d+) hours/]),
  fact("a known fault is red again, hours", repeatRed, [ALARM, /red\s+at most every (\d+) hours/]),
  fact("mail backup without a run, minutes", mailGap, [ALARM, /no scheduled run for (\d+) min/], [`${O}mail-trigger.md`, /alarm after (\d+) min/]),
  fact("purge or store run missing, hours", (c) => gap("purge-db.yml", "maxGapMinutes")(c) / 60, [ALARM, /`store-readback.yml` \| no run or no good run for (\d+) h/]),
  fact("backup missing, hours", backupGap, [ALARM, /`db-backup.yml` \| no run or no good run for (\d+) h/], [ALARM, /The (\d+) hours of the backup/], [BACKUP, /newest one is older than (\d+) hours/], [`${CARD}backup-needed.md`, /older than (\d+) hours/]),
  fact("deep health answer, seconds", over(num("src/app/api/health/deep/route.ts", "DB_TIMEOUT_MS"), 1000), [`${O}health-and-version.md`, /`intake` pool, (\d+) s timeout/]),
  fact("job ages answer, seconds", over(num("src/app/api/health/jobs/route.ts", "DB_TIMEOUT_MS"), 1000), [`${O}health-and-version.md`, /`mail` pool, (\d+) s timeout/]),
  fact("hours between two copies", ({ read }) => must(/cron: '17 \*\/(\d+) \* \* \*'/.exec(read(".github/workflows/db-backup.yml"))?.[1], "timer of db-backup.yml"), [BACKUP, /a copy every (\d+) hours/], [ALARM, /planned: every (\d+) hours/], [BACKUP, /a timer of 3 seconds in place of (\d+) hours/], [BACKUP, /one run every (\d+) hours/]),
  fact("largest copy, GB", over(num("scripts/backup/private-target.mjs", "MOST_BYTES"), 1e9), [BACKUP, /larger than (\d+) GB/]),
  fact("connections of the count role", ({ read }) => must(/CONNECTION LIMIT (\d+)/.exec(read("db/operations/prepare-empty-target.sql"))?.[1], "CONNECTION LIMIT"), [`${O}empty-target-accesses.md`, /\| Connections \| \d+ \| \d+ \| (\d+),/]),
  fact("connections of the form login", ({ read }) => must(/"intake_role" LOGIN .*CONNECTION LIMIT (\d+)/.exec(read("db/operations/prepare-empty-target.sql"))?.[1], "CONNECTION LIMIT"), [`${CARD}database-away.md`, /<intake> CONNECTION LIMIT (\d+)/]),
  fact("connections of the mail login", ({ read }) => must(/"mail_role" LOGIN .*CONNECTION LIMIT (\d+)/.exec(read("db/operations/prepare-empty-target.sql"))?.[1], "CONNECTION LIMIT"), [`${CARD}database-away.md`, /<mail> CONNECTION LIMIT (\d+)/]),
  fact("form rules of a _headers file", ({ read }) => field("scripts/cloudflare-static-config.mjs", "headerRules")({ read }), [`${O}content-security.md`, /than the (\d+) rules a `_headers`/]),

  // Dates that end
  fact("earliest claim", claims, [`${O}registry-expiry.md`, /Clock 1: claims \((\d{4}-\d\d-\d\d)\)/], [`${O}registry-expiry.md`, /portfolio-registry\.json` \| (\d{4}-\d\d-\d\d)/], [`${O}maintenance.md`, /`expiresAt`, earliest (\d{4}-\d\d-\d\d)/]),
  fact("earliest store row", stores, [`${O}registry-expiry.md`, /Clock 2: store manifest \((\d{4}-\d\d-\d\d)\)/], [`${O}registry-expiry.md`, /store-manifest\.json` \| (\d{4}-\d\d-\d\d)/], [`${O}maintenance.md`, /store manifest \(earliest (\d{4}-\d\d-\d\d)/]),
  fact("date of the exported file", found("public/portfolio-registry.json", /"asOf": *"([\d-]+)"/), [`${O}registry-expiry.md`, /`asOf` date \(now (\d{4}-\d\d-\d\d)\)/]),
  fact("end of security.txt", security, [`${O}maintenance.md`, /security\.txt`, now (\d{4}-\d\d-\d\d)/]),
];

const missing = (code, doc, side) => [...code].filter((x) => !doc.has(x)).map((x) => `${x} is ${side}`);
const both = (code, doc) => [...missing(code, doc, "in the code, not in the document"), ...missing(doc, code, "in the document, not in the code")];
const names = (text, re = /`([A-Z][A-Z0-9_]{3,})`/g) => new Set([...text.matchAll(re)].map((m) => m[1]));

export const SAME_LISTS = [
  {
    doc: `${O}settings.md`, name: "settings and the state of the day",
    differences({ read }) {
      const said = new Set([...read(this.doc).matchAll(/^\| `([A-Z0-9_]+)` \| (\w+) \| (\w+) \| ([^|]+) \|/gm)].map((m) => `${m[2]} ${m[1]} (${m[3]}) = ${m[4].trim()}`));
      return both(new Set(SETTINGS.map((r) => `${r.place} ${r.name} (${r.kind}) = ${dayText(r.day)}`)), said);
    },
  },
  {
    doc: `${O}settings.md`, name: "timers",
    differences({ read }) {
      const said = new Set([...read(this.doc).matchAll(/^\| `([^`]+)` \| (prepared timer|timer) \| `([^`]+)` \| (\w+) \|/gm)].map((m) => `${m[1]} · ${m[2]} ${m[3]} → ${m[4]}`));
      return both(new Set(TRIGGERS.filter((t) => / timer \S/.test(t.id)).map((t) => `${t.id} → ${t.after}`)), said);
    },
  },
  {
    doc: `${O}production-profile.md`, name: "bindings and variables of the production file",
    differences({ read }) {
      const text = read("wrangler.production.jsonc").replace(/^\s*\/\/.*$/gm, "");
      // The names the file gets on the day of the move are a list of their own (the document calls it CANDIDATE_VARS); any other is new.
      const candidate = new Set(SETTINGS.filter((r) => r.place === "file").map((r) => r.name));
      const code = new Set([...text.matchAll(/"binding":\s*"(\w+)"/g), ...(/"vars":\s*\{([^}]*)\}/.exec(text)?.[1] ?? "").matchAll(/"(\w+)":/g)].map((m) => m[1]).filter((name) => !candidate.has(name) && name !== OPENING)); // OPENING: only in the commit of the plainer version
      return both(code, names(must(/Names of both definitions:[\s\S]*?no secret\./.exec(read(this.doc))?.[0], "the names of both definitions")));
    },
  },
  {
    doc: "docs/security/components-and-exceptions.md", name: "workflows with a timer",
    differences({ files, read }) {
      const code = new Set(files.filter((f) => /^\.github\/workflows\/.*\.yml$/.test(f) && /^ {2}schedule:/m.test(read(f))).map((f) => f.slice(18, -4)));
      return both(code, new Set([...must(/scheduled workflows? \(([^)]*)\)/.exec(read(this.doc))?.[1], "the scheduled workflows").matchAll(/`([\w-]+)`/g)].map((m) => m[1])));
    },
  },
  {
    doc: `${O}cards/README.md`, name: "one card per incident, each with the same parts",
    differences({ files, read }) {
      const cards = files.filter((f) => /^docs\/operations\/cards\/(?!README)[\w-]+\.md$/.test(f));
      const linked = new Set([...read(this.doc).matchAll(/\]\(([\w-]+\.md)\)/g)].map((m) => m[1]));
      const out = both(new Set(cards.map((f) => f.split("/").pop())), linked);
      for (const f of cards) for (const part of CARD_PARTS) if (!section2(read(f)).includes(part)) out.push(`${f} has no part "${part}"`);
      return out;
    },
  },
  {
    doc: `${O}cards/key-leaked.md`, name: "every secret has a row",
    differences({ read }) {
      const said = names(read(this.doc));
      return SETTINGS.filter((r) => r.kind === "secret" && !NO_SECRET.test(r.name) && !said.has(r.name)).map((r) => `${r.name} is in the code, not in the document`);
    },
  },
];

/** Entered as a secret, but nobody gains anything by knowing it. */
const NO_SECRET = /^(SENDGRID_TEMPLATE_|MAIL_GOOGLE_USER$|MAIL_SES_KEY_ID$|MAIL_QUOTA_|STAFF_NOTICE_|MAIL_EVENTS_PUBLIC_KEY$|YULA_BACKUP_TARGET_REGION$|YULA_MOTION_CONSENT_ENDPOINT$|YULA_PLATFORM$|UX_PROTOTYPE$|ERROR_REPORTS_CONTROL_UNTIL$)/;
export const CARD_PARTS = ["You see", "First look", "Do", "Stop when", "Done when", "Only the founder"];
const section2 = (text) => [...text.matchAll(/^## (.+)$/gm)].map((m) => m[1].trim());
export const dayText = (day) => (typeof day === "string" ? day : `before ${day.before}, after ${day.after}`);

const rule = (what, why, ...docs) => ({ what, why, ...(docs.length ? { docs } : {}) });
const HERE = ".github/ci/README.md";
const PREVIEW = "docs/cloudflare-preview.md";

/** Rightly not in this checkout. `what`: the exact name, or a pattern; without a document it holds everywhere. */
export const NOT_HERE = [
  rule(/^(robots\.txt|prerender-manifest\.json|worker\.js|site-worker\.js|coverage\/coverage-summary\.json)$/, "made by the build or a test run"),
  rule(/^(vercel\.json|osv-scanner\.toml|\.github\/dependabot\.yml\|yaml|\.\/instrumentation.*|src\/pages\/)$/, "the document says that there is none"),
  rule(/^(X[.\/-].*|X|tests\/x\.ts|docs\/x\.md\.ts|e2e\/a\/b\.spec\.ts|tests\/deep\/x\.test\.ts|hashlib\.py|json\.py|instrumentation\(.*)$/, "a made-up file name in an example", HERE),
  rule(/^(summary\.md|results\.json|security-scan\.yml|reviewed-source-changes\.json)$/, "written during a run, or named as removed", HERE),
  rule(/^(scratch|projects)\//, "lies outside the repository"),
  rule(/^(src\/)?proxy\.ts$/, "the new form that is not used", `${O}middleware-form.md`),
  rule(/^(pubspec\.yaml|app\.json|docs\/support\/FAQ\.md|lib\/|app\/).*/, "file of a product's own repository", `${O}help-questions.md`),
  rule(/^`:\d+(-\d+)?`$/, "line of a product's own repository at a named commit", `${O}help-questions.md`),
  rule("content/meta/lesson_counts.v1.json", "file of a product's own repository", `${O}ostinato-lesson-counts.md`),
  rule(/^(OPEN_NEXT_DEPLOY|passThroughOnException|maybeDelegateToOpenNextDeployCommand)$/, "a name inside an installed package", PREVIEW),
  rule(/^(CLOUDFLARE_ACCOUNT_ID|CLOUDFLARE_PREVIEW_API_TOKEN)$/, "read by wrangler or kept by the founder, not by our code"),
  rule(/^(usage_exceeded)$/, "word of the old host", RUN),
  rule(/^(\.upptimerc\.yml|yulalab-status\/\.upptimerc\.yml|links\/README\.md)$/, "file of another repository of ours", RUN),
  rule("cron-watch.yml", "a plan that was never built; the document says so", RUN),
  rule("*/15 * * * *", "timer of the older published version, in a table of versions", RUN),
  rule(".github/ci/static-day-boundary.test.cjs", "file of the links repository", `${O}cloudflare-boundary.md`),
  rule(/^error\.tsx$/, "the document says that there is none"),
  rule("drafts/release-notes/<tarih>.md", "written by the tool, not kept", "drafts/README.md"),
  rule("get_file", "a command of a design tool", "CLAUDE.md"),
  rule("PGCLIENT_ENCODING", "read by the pg driver, which puts the name together itself", `${O}migration-runner.md`),
  rule("PLAYWRIGHT_SKIP_BROWSER_GC", "read by Playwright itself while it installs browsers", ".github/ci/README.md"),
  rule("YULA_MIGRATE_THROWAWAY_DB", "the document says that it is ignored", `${O}migration-runner.md`),
  rule(/^(yula_src|roles_only)$/, "name of a throw-away database", BACKUP),
  rule(/^(tool\.txt|machine\.json|runs\.txt|comparison\.json)$/, "written by the comparison", `${O}speed-comparison.md`),
  rule(/^rehearsal\.(md|json)$/, "written by the rehearsal", `${O}opening-rehearsal.md`),
  rule("CAMERA_TODAY", "the document says that it was removed", "docs/product-card-audit.md"),
  rule("state_change", "column of PostgreSQL itself", `${O}cards/database-away.md`),
  rule("backend_start", "column of PostgreSQL itself", `${O}cards/database-away.md`),
  rule("backend_start", "column of PostgreSQL itself", `${O}cards/key-leaked.md`),
  rule("client_addr", "column of PostgreSQL itself", `${O}cards/database-away.md`),
  rule("client_addr", "column of PostgreSQL itself", `${O}cards/key-leaked.md`),
  rule("max_connections", "setting of PostgreSQL itself", `${O}cards/database-away.md`),
  rule("superuser_reserved_connections", "setting of PostgreSQL itself", `${O}cards/database-away.md`),
  rule("notAfter", "word in the answer of openssl", `${O}cards/domain-or-certificate.md`),
  rule("clientTransferProhibited", "word in the answer of whois", `${O}cards/domain-or-certificate.md`),
  rule("licenses", "a command of pnpm itself", "docs/security/components-and-exceptions.md"),
  rule("THIRD-PARTY-NOTICES.txt", "file inside a package", "docs/security/components-and-exceptions.md"),
  rule(/^(build_og_fonts\.py|render_static_cards\.mjs)$/, "tool that was used once and is not kept", "public/brand/og/FONTS.md"),
];
