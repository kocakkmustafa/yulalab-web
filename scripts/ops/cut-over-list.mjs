/**
 * YL-045: the one list of settings for the day the finished site moves to Cloudflare. Names and wanted states, never a
 * secret value. Read by cut-over-check.mjs; explained in docs/operations/cut-over.md.
 *
 * place  file     `vars` of wrangler.production.jsonc: the command reads the value itself
 *        site     secrets of the site Worker: said on the sheet the operator fills in
 *        trigger  the mail timer Worker (workers/mail-trigger): sheet
 *        purge    the deletion timer Worker (workers/purge): sheet
 *        github   secrets and variables of the repository's Actions, without those of an environment: sheet
 *        old      the old host: sheet
 * day    the state it must have; `{ before, after }` when it changes with the move of the domain
 * kind   secret (there, missing) | switch (on, off) | text (right, wrong, missing) | pair (same, other)
 * soon   comes with a change that is not in every checkout yet: asked for only once the code reads it
 * provider  belongs to one mail sender: must be there when `src/data/mail-provider-switch.ts` names it, else "either". `day` is the state with SendGrid.
 *
 * `day: "either"`: known, must be stated, decides nothing here. To change what the day needs, change the row, with review.
 */
const FORMS = "forms";
const MAIL = "mail";
const row = (place, kind, name, day, why, more = {}) => Object.freeze({ place, kind, name, day, why, ...more });

export const SETTINGS = Object.freeze([
  // Switches in the reviewed file. `day` is the exact text the code expects.
  row("file", "switch", "LEADS_ENABLED", "1", "contact form, consulting form, data request form (account deletion)", { group: FORMS }),
  row("file", "switch", "STUDIO_ENABLED", "true", "studio form and its page", { group: FORMS }),
  row("file", "switch", "ALTCHA_ENABLED", "1", "check against robots; needs ALTCHA_HMAC_KEY and the privacy notice", { group: FORMS }),
  row("file", "switch", "REQUEST_GATE_ENABLED", "1", "request limit that all servers share; needs the privacy notice", { group: FORMS }),
  row("file", "switch", "NEXT_PUBLIC_ATTRIBUTION_ENABLED", "0", "visit count; own step later; the Links page only after its own script asks the visitor"),
  row("file", "switch", "EVENTS_V2_ENABLED", "0", "second generation of the visit count; own step later"),
  row("file", "switch", "NEXT_PUBLIC_FIELD_SPEED_ENABLED", "0", "speed measurement; own step later, the last one"),
  row("file", "switch", "NEXT_PUBLIC_PRESS_PAGE_ENABLED", "0", "press page (YL-108); OFF until the founder says otherwise"),
  row("file", "switch", "NEXT_PUBLIC_JOURNEY_PAGES", "1", "new look of the products list and the text pages (YL-104); opened by the founder on 2026-12-25"),
  row("file", "switch", "NEXT_PUBLIC_JOURNEY_SCENE", "0", "scroll scene of the projects list (YL-106); OFF until the founder says otherwise"),
  row("file", "switch", "ERROR_REPORTS_ENABLED", "0", "error reports; own step later"),
  row("file", "switch", "MAIL_SITE_TEXT_ENABLED", "0", "our own mail texts; off = the texts stored at the mail provider"),
  row("file", "switch", "MAIL_QUOTA_ENABLED", "0", "mail limits from the provider's numbers; off = the fixed budgets"),
  row("file", "switch", "YULA_PURGE_ENABLED", "0", "automatic deletion; OFF until the founder says otherwise"),
  row("file", "text", "YULA_DATABASE_SCHEMA", "yulalab_private", "schema of the site's tables"),
  row("file", "text", "YULA_MAIL_FROM", "yula@yulalab.com", "sender address", { group: MAIL }),
  row("file", "text", "YULA_FROM_NAME", "Yula Lab", "sender name; must be the name the code expects, or no mail leaves", { group: MAIL }),
  row("file", "text", "YULA_REPLY_TO", "yula@yulalab.com", "answer address", { group: MAIL }),
  row("file", "text", "YULA_LEADS_INTERNAL_ADDRESS", "yula@yulalab.com", "where the note to ourselves goes", { group: MAIL }),

  // Entered as type "Secret", also where the content is no secret: a deploy keeps secrets and drops other panel variables.
  row("site", "secret", "YULA_HEALTH_SECRET", "there", "opens the deep health answer"),
  row("site", "secret", "YULA_INTAKE_DATABASE_URL", "there", "the forms write with this access", { group: FORMS }),
  row("site", "secret", "ALTCHA_HMAC_KEY", "there", "32 bytes or more", { group: FORMS }),
  row("site", "secret", "ALTCHA_HMAC_KEY_PREVIOUS", "missing", "only while the key is being changed"),
  row("site", "secret", "DATA_REQUEST_TOKEN_CURRENT_KEY_ID", "there", "name of the key below", { group: FORMS }),
  row("site", "secret", "DATA_REQUEST_TOKEN_CURRENT_SECRET", "there", "signs the link of the verification mail", { group: FORMS }),
  row("site", "secret", "DATA_REQUEST_TOKEN_PREVIOUS_KEY_ID", "missing", "only while the key is being changed"),
  row("site", "secret", "DATA_REQUEST_TOKEN_PREVIOUS_SECRET", "missing", "only while the key is being changed"),
  row("site", "secret", "DATA_REQUEST_COMPLETION_SECRET", "there", "our side can close a data request", { group: FORMS }),
  row("site", "secret", "DATA_REQUEST_COMPLETION_EXPIRES_AT", "there", "end of the line above; an ended time closes the staff route", { group: FORMS }),
  row("site", "secret", "YULA_MAIL_DATABASE_URL", "there", "the mail run reads the queue with this access", { group: MAIL }),
  row("site", "secret", "MAIL_CRON_SECRET", "there", "opens the mail run; a NEW value, see the row of the old host", { group: MAIL }),
  row("site", "secret", "SENDGRID_API_KEY", "there", "sends the mail", { group: MAIL, provider: "sendgrid" }),
  row("site", "secret", "SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_TR", "there", "stored mail text, while our own texts are off", { group: MAIL, provider: "sendgrid" }),
  row("site", "secret", "SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_EN", "there", "stored mail text, while our own texts are off", { group: MAIL, provider: "sendgrid" }),
  row("site", "secret", "SENDGRID_TEMPLATE_LEAD_INTERNAL_ROUTE_TR", "there", "stored text of the note to ourselves", { group: MAIL, provider: "sendgrid" }),
  row("site", "secret", "MAIL_GOOGLE_KEY", "either", "sends the mail while the switch says Google: the key file of the service account", { group: MAIL, provider: "google", soon: "YL-094" }),
  row("site", "secret", "MAIL_GOOGLE_USER", "either", "the user in whose name Google sends", { group: MAIL, provider: "google", soon: "YL-094" }),
  row("site", "secret", "MAIL_SES_KEY_ID", "either", "sends the mail while the switch says Amazon, the reserve: the name of the access key", { group: MAIL, provider: "ses", soon: "WEBSITE-M52" }),
  row("site", "secret", "MAIL_SES_SECRET_KEY", "either", "the secret key to that name", { group: MAIL, provider: "ses", soon: "WEBSITE-M52" }),
  row("site", "secret", "YULA_TALLY_DATABASE_URL", "either", "counting visits and speeds writes with this access; only needed once a count is on, the forms never use it"),
  row("site", "secret", "ATTRIBUTION_SECRET", "either", "only needed once the visit count is on"),
  ...["HOUR", "DAY", "MONTH", "OTHER_PRODUCTS_PERCENT", "RECIPIENT_DAY", "TIME_ZONE"].map((k) =>
    row("site", "secret", `MAIL_QUOTA_${k}`, "missing", "number of the mail limits, which are off")),
  row("site", "secret", "MAIL_QUOTA_MONTH_START", "missing", "number of the mail limits, which are off", { soon: "YL-062" }),
  row("site", "secret", "CRON_SECRET", "missing", "opens the deletion route; never on this Worker"),
  ...["INTAKE", "MAIL"].map((k) => row("site", "secret", `YULA_${k}_HYPERDRIVE`, "missing", "the prepared way through Hyperdrive is a binding in the reviewed file, both roles or none; never a secret")),
  row("site", "secret", "YULA_TALLY_HYPERDRIVE", "missing", "the same for counting, only next to the two others; never a secret"),
  row("site", "secret", "YULA_PURGE_DATABASE_URL", "missing", "access that may delete; never on this Worker"),
  row("site", "secret", "YULA_COUNT_DATABASE_URL", "missing", "access of the count job; never on this Worker"),
  row("site", "secret", "YULA_MOTION_CONSENT_ENDPOINT", "missing", "tests only: would send parents' consents to another address"),
  row("site", "secret", "YULA_PLATFORM", "missing", "the Worker is recognised without it"),
  row("site", "secret", "UX_PROTOTYPE", "missing", "opens draft pages"),
  row("site", "secret", "ERROR_REPORTS_CONTROL_UNTIL", "missing", "only during the test of the error reports", { soon: "YL-077" }),
  row("site", "secret", "STAFF_NOTICE_ENABLED", "there", "`1`: tells our mailbox that a data request was confirmed; the privacy notice says so, and without it nobody of us is told", { group: FORMS, soon: "YL-063" }),
  row("site", "secret", "STAFF_NOTICE_TO", "there", "the mailbox that gets that note; without it the note is refused", { group: FORMS, soon: "YL-063" }),
  row("site", "secret", "STAFF_NOTICE_TO_LIFEOS", "missing", "not used: one mailbox for every product", { soon: "YL-063" }),
  row("site", "secret", "STAFF_NOTICE_TO_MOTION", "missing", "not used: one mailbox for every product", { soon: "YL-063" }),
  row("site", "secret", "MAIL_EVENTS_PUBLIC_KEY", "either", "checks delivery messages of the mail provider", { soon: "YL-063" }),

  row("trigger", "secret", "MAIL_CRON_SECRET", "there", "the same new value as on the site Worker", { group: MAIL }),
  row("trigger", "switch", "LEADS_ENABLED", { before: "off", after: "on" }, "opens the 5-minute timer; before the move it would call the old host"),
  row("trigger", "text", "MAIL_DRAIN_BASE_URL", { before: "missing", after: "right" }, "address of the site, without a path"),
  row("trigger", "switch", "TIMER_WATCH_ENABLED", "off", "asks GitHub once a day whether our timers there still run; own step later"),
  row("trigger", "text", "TIMER_WATCH_REPOSITORY", "either", "for that question: `owner/name` of the public repository"),

  row("purge", "switch", "YULA_PURGE_ENABLED", "off", "opens the daily deletion timer; OFF until the founder says otherwise"),
  row("purge", "text", "YULA_DATABASE_SCHEMA", "right", "stated = the timer Worker exists and stands ready"),
  row("purge", "secret", "YULA_PURGE_DATABASE_URL", "either", "the access that may delete lies here and nowhere else"),
  row("purge", "secret", "CRON_SECRET", "missing", "the Worker makes its own for each run"),
  row("purge", "text", "YULA_PURGE_HYPERDRIVE", "either", "binding: the way to a database whose certificate comes from the provider's own authority; never on the site Worker"),

  row("github", "secret", "MAIL_CRON_SECRET", "there", "the same new value as on the site Worker", { group: MAIL }),
  row("github", "switch", "YULA_LEADS_ENABLED", { before: "off", after: "on" }, "opens the 6-hour backup of the timer"),
  row("github", "text", "YULA_MAIL_DRAIN_BASE_URL", { before: "missing", after: "right" }, "address of the site, without a path"),
  row("github", "secret", "YULA_PURGE_DATABASE_URL", "missing", "not among the repository's own secrets: its only place is the environment `purge-prod`, where every run waits for the founder's approval"),
  row("github", "secret", "YULA_COUNT_DATABASE_URL", "either", "count job, reads only"),
  row("github", "text", "YULA_DATABASE_SCHEMA", "either", "count job"),
  row("github", "secret", "YULA_BACKUP_DATABASE_URL", "either", "backup job"),
  row("github", "secret", "YULA_BACKUP_AGE_RECIPIENT", "either", "backup job"),
  row("github", "secret", "YULA_BACKUP_TARGET_URL", "either", "backup job, private target"),
  row("github", "secret", "YULA_BACKUP_TARGET_REGION", "either", "backup job, private target"),
  row("github", "secret", "YULA_BACKUP_TARGET_KEY_ID", "either", "backup job, private target"),
  row("github", "secret", "YULA_BACKUP_TARGET_SECRET", "either", "backup job, private target"),
  row("github", "text", "YULA_BACKUP_PG_MAJOR", "either", "backup job"),
  row("github", "text", "YULA_DATABASE_CA", "either", "backup and count job: the public certificate of a provider with an authority of its own"),
  row("github", "text", "YULA_JOBS_BASE_URL", "either", "alarm for late jobs", { soon: "YL-077" }),
  row("github", "secret", "YULA_ALARM_TOKEN", "either", "alarm for late jobs", { soon: "YL-077" }),
  row("github", "secret", "YULA_ALARM_REPOSITORY", "either", "alarm for late jobs", { soon: "YL-077" }),
  row("github", "switch", "YULA_JOB_ALARM_ENABLED", "either", "alarm for late jobs", { soon: "YL-077" }),
  row("github", "secret", "YULA_HEALTH_SECRET", "either", "alarm for late jobs", { soon: "YL-077" }),

  row("old", "pair", "MAIL_CRON_SECRET", "other", "compared with the new site (`other` also while the new one holds none): an old timer calls the address of the site, which is the new site after the move"),
  row("old", "switch", "LEADS_ENABLED", "off", "forms of the old site; off also stops its mail timer"),
  row("old", "switch", "YULA_PURGE_ENABLED", "off", "off stops its deletion timer"),
]);

/**
 * YL-MOVE1: the two kinds of candidate. `full` is the site with its forms, mail and database; its days stand in the rows above.
 * `first move` is the finished site at the next host with forms, database, mail, counting and Studio closed. Its days follow from
 * the same rows, so a new row is closed there until someone says otherwise here.
 */
export const KINDS = Object.freeze(["full", "first move"]);
const FIRST_DAY = Object.freeze({
  "file NEXT_PUBLIC_JOURNEY_PAGES": "1",
  "site YULA_HEALTH_SECRET": "there",
  "trigger MAIL_CRON_SECRET": "missing",
  "trigger LEADS_ENABLED": "off",
  "trigger MAIL_DRAIN_BASE_URL": "missing",
  "purge YULA_DATABASE_SCHEMA": "either", // The timer Worker may stand ready or not be there: nothing is stored.
  "github MAIL_CRON_SECRET": "either", // Opens nothing: the site has no mail secret, and the switch below is off.
  "github YULA_LEADS_ENABLED": "off",
  "github YULA_MAIL_DRAIN_BASE_URL": "either",
});
/** The state a row must have in the first move. A switch of the file that is not written there is off for the code, and right here. */
export function firstMoveDay(r) {
  const own = FIRST_DAY[`${r.place} ${r.name}`];
  if (own) return own;
  if (r.place === "site") return "missing";
  if (r.place === "file") return r.kind === "switch" ? (r.name === "STUDIO_ENABLED" ? "false" : "0") : "either";
  return r.day;
}

/** What the first move does not ask, and why. Always printed. */
export const FIRST_MOVE_NOT_ASKED = Object.freeze([
  ["the next privacy notice, its recipients and its places", "it must be OFF: the pages keep the published texts, and only the sentences on the host and the dated entries of that day are new"],
  ["the forms in the built pages", "the other way round: no page may hold one, and the places where a form would be must show our mail address"],
  ["the database: address, migrations, rights, backup, restore", "no access to one may be entered on the site, so it stores nothing; what the closed timers and the jobs on GitHub hold opens nothing here"],
  ["mail: sender, sender name, stored texts, keys", "no key may be entered, so the site sends nothing"],
  ["the mail timers and the deletion timer in operation", "they must be closed: nothing waits and nothing is stored; their code is still read"],
  ["counting visits, speed and errors", "all of it must be off, as in the full version on its day"],
]);

/** Set by the build, the test runner or the host itself. Nothing to decide on the day. */
export const NOT_A_SETTING = Object.freeze([
  "NODE_ENV", "NETLIFY", "VERCEL", "VERCEL_URL", "VERCEL_GIT_COMMIT_SHA", "URL", "NEXT_RUNTIME", "NEXT_PHASE", "COMMIT_REF", "WORKERS_CI_COMMIT_SHA", "WORKERS_CI",
  "GITHUB_REPOSITORY", "GITHUB_STEP_SUMMARY", "GITHUB_TOKEN", "GITHUB_EVENT_PATH", "GITHUB_REF", "GITHUB_SHA",
  // Fixed by productionBuildEnv or kept out by it (tests/cloudflare-production-profile.test.ts).
  "NEXT_PUBLIC_W8_EXPERIENCE", "NEXT_PUBLIC_SITE_URL", "YULA_BUILD_SHA", "YULA_IMG_VARIANTS", "YULA_PREVIEW_NOINDEX",
  "LIFEOS_DEMO_ENABLED", "OSTINATO_DEMO_ENABLED", "BRAAVOLABS_DEMO_ENABLED",
  // The mail timer Worker's own name; it has a row under "trigger".
  "MAIL_DRAIN_BASE_URL",
  // An error name, not a setting.
  "DATA_REQUEST_TOKEN_KEYRING",
  // Files of the separate alarm repository (YL-077), not of this one.
  "YULA_ALARM_PERSON", "YULA_ALARM_DRILL", "YULA_SITE_REPOSITORY",
]);

/** Words a sheet may hold per kind. Anything else is refused without being printed. */
export const WORDS = Object.freeze({
  secret: ["there", "missing"],
  switch: ["on", "off"],
  text: ["right", "wrong", "missing"],
  pair: ["same", "other"],
});
export const SHEET_PLACES = Object.freeze(["site", "trigger", "purge", "github", "old"]);
export const MOMENTS = Object.freeze(["before", "after"]);

/** What a green answer does not cover. Always printed. */
export const FOR_A_PERSON = Object.freeze([
  "whether a secret holds the RIGHT value: only the read-back of cut-over.md shows it",
  "whether the sheet was filled in from the panels today",
  "automatic deletion is off: from the first form record on, the published periods need it or a run by hand (first after a day: counters of the request limit; after 30 days: data requests, sending queue)",
  "the approval of the privacy text by the founder and the readers of each language",
  "database: migrations, rights and backup",
]);

/** The same for the first move. */
export const FOR_A_PERSON_FIRST_MOVE = Object.freeze([
  "whether the health secret holds the RIGHT value: `/api/health/deep` with it answers 503 `db_unavailable`, because there is no database; 401 means a wrong value, `disabled` none",
  "whether the sheet was filled in from the panels today, and whether a panel holds a name that the sheet does not ask for",
  "the words of the sentences of that day, in every language, and whether a page names yet another host",
  "what the addresses behind the closed forms answer: only a call to the running version shows it",
  "whether the parents' approval page works on the next host: only trying it there shows it",
  "the way back",
]);
