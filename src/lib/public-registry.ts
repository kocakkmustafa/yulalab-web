import { storeAddressReads } from "../data/public-registry";
import type { ClaimState, ProductClaim, ProductPublicRecord, VerificationMethod } from "./types";

/**
 * Structural, time-independent fail-closed rules (roadmap §6). Deliberately
 * does NOT check whether verifiedAt/expiresAt have actually passed — that's
 * a freshness concern, checked at render time by isExpired() below, not a
 * build-blocking one. Mixing the two turns "nobody re-verified a claim in
 * 24 hours" into "the build is broken", which breaks CI on days nobody
 * touches this repo even though no code regressed. See
 * ../workspace/Y-P0-002-CSP-NONCE-SCOPE-KARARI.md and
 * ../workspace/TASARIM-RISKI-STORE-EXPIRY-BUILD.md for the same reasoning
 * applied to CSP and to this registry respectively.
 */

/**
 * Canonical, zero-padded ISO date. Enforced because freshness compares
 * these lexicographically: `"2026-9-18"` — one missing zero — sorts below
 * every real date, so the claim never expires until the year rolls over.
 * Measured: with only a presence check, that typo left the whole suite
 * green and validateRegistry empty while an expired claim stayed published
 * under "Verified claims" for three extra months.
 */
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function dateErrors(label: string, value: string | undefined): string[] {
  if (!value) return [`${label} missing`];
  if (!ISO_DATE.test(value)) return [`${label} must be a canonical YYYY-MM-DD date`];
  return [];
}

/** States that may back a present-tense statement (ana talimat §8.5). */
export const VERIFIED_CLAIM_STATES: readonly ClaimState[] = [
  "production_verified",
  "beta_verified",
  "source_verified",
];

/** States that must never read as something the product does today. */
const NOT_PRESENT_TENSE_STATES: readonly ClaimState[] = ["prototype", "planned", "unknown"];

/**
 * A statement for a prototype/planned/unknown claim must say so itself.
 * Without this, flipping `publishableAsPresentTense` off while leaving a
 * present-tense sentence ("X supports Y") still ships the over-claim through
 * any consumer that reads `statementTr/En` and ignores the flag (the
 * links.yulalab.com JSON, JSON-LD). Words checked, not sniffed from grammar:
 * the marker has to be literally in the text.
 */
// The marker must START a word ("unplanned", "targeted" and "goals" are not
// markers) and match either spelling of "yakında"/"YAKINDA" — the `i` flag
// does not fold the Turkish dotless ı.
const NOT_YET_MARKER =
  /(?<![\p{L}])(planlan|planned|prototip|prototype|yak[ıi]nda|coming soon|henüz|not yet|hedef|target\b|goal\b|will\s|olacak|doğrulanmad|unverified|unknown|bilinmiyor)/iu;

const PRESENT_TENSE_EVIDENCE_METHODS: readonly VerificationMethod[] = ["store_build", "live_e2e"];
const SOURCE_EVIDENCE_METHODS: readonly VerificationMethod[] = ["source_review", "ci"];

function claimStateErrors(record: ProductPublicRecord, claim: ProductClaim): string[] {
  const errors: string[] = [];
  const state = claim.claimState;
  const out = (msg: string) => `${record.slug}: claim ${claim.id} ${msg}`;

  // Rule 1 — never present tense for planned/prototype/unknown.
  if (state && NOT_PRESENT_TENSE_STATES.includes(state)) {
    if (claim.publishableAsPresentTense === true) {
      errors.push(out(`is ${state} but publishableAsPresentTense is true`));
    }
    // Rule 6 — and the text itself must not read as present tense.
    for (const [lang, text] of [
      ["Tr", claim.statementTr],
      ["En", claim.statementEn],
    ] as const) {
      if (text.trim() !== "" && !NOT_YET_MARKER.test(text)) {
        errors.push(out(`is ${state} but statement${lang} reads as present tense (no planned/prototype/unverified marker)`));
      }
    }
  }

  // Present tense needs a verified state behind it (covers a missing state).
  if (claim.publishableAsPresentTense === true && !(state && VERIFIED_CLAIM_STATES.includes(state))) {
    errors.push(out("is publishableAsPresentTense without a verified claimState"));
  }

  // Rule 2 — production/beta need store or live evidence, a build, and a matching surface.
  if (state === "production_verified" || state === "beta_verified") {
    if (!claim.verificationMethod || !PRESENT_TENSE_EVIDENCE_METHODS.includes(claim.verificationMethod)) {
      errors.push(out(`${state} requires verificationMethod store_build or live_e2e`));
    }
    if (!claim.buildOrCommit) errors.push(out(`${state} requires buildOrCommit`));
    const surfaceOk = record.surfaces.some((s) =>
      state === "production_verified" ? s.status === "live" : s.status === "live" || s.status === "beta",
    );
    if (!surfaceOk) {
      errors.push(out(`${state} requires a ${state === "production_verified" ? "live" : "live or beta"} surface on the record`));
    }
  }

  // Rule 3 — source_verified needs a source read, a commit, and the matching evidenceKind.
  if (state === "source_verified") {
    if (!claim.verificationMethod || !SOURCE_EVIDENCE_METHODS.includes(claim.verificationMethod)) {
      errors.push(out("source_verified requires verificationMethod source_review or ci"));
    }
    if (claim.evidenceKind !== "source-code-verified") {
      errors.push(out("source_verified requires evidenceKind source-code-verified"));
    }
    if (!claim.buildOrCommit) errors.push(out("source_verified requires buildOrCommit"));
  }

  // Rule 4 — "none" is the product vouching for itself, and nothing more.
  if (claim.verificationMethod === "none" && claim.evidenceKind !== "self-reported") {
    errors.push(out("verificationMethod none requires evidenceKind self-reported"));
  }

  return errors;
}

export function validateRecord(record: ProductPublicRecord): string[] {
  const errors: string[] = [];
  const where = (msg: string) => `${record.slug}: ${msg}`;

  const knownLifecycles = ["live", "beta", "research", "archived"];
  if (!knownLifecycles.includes(record.lifecycle)) {
    errors.push(where(`unknown lifecycle "${record.lifecycle}"`));
  }

  for (const surface of record.surfaces) {
    // A surface still being built has nothing to source yet — only surfaces
    // claiming to be live or beta right now must prove it.
    if (surface.status === "live" || surface.status === "beta") {
      if (!surface.source) errors.push(where(`${surface.kind} surface missing source`));
      for (const e of dateErrors(`${surface.kind} surface verifiedAt`, surface.verifiedAt)) {
        errors.push(where(e));
      }
      for (const e of dateErrors(`${surface.kind} surface expiresAt`, surface.expiresAt)) {
        errors.push(where(e));
      }
    }
  }

  if (record.lifecycle === "live" || record.lifecycle === "beta") {
    for (const shot of record.screenshots) {
      if (!shot.sourceBuild) errors.push(where(`screenshot ${shot.path} missing sourceBuild`));
      if (!shot.capturedAt) errors.push(where(`screenshot ${shot.path} missing capturedAt`));
    }
  }

  for (const claim of record.claims) {
    const hasTr = claim.statementTr.trim() !== "";
    const hasEn = claim.statementEn.trim() !== "";
    if (hasTr !== hasEn) {
      errors.push(
        where(`claim ${claim.id} has only one of statementTr/statementEn — both or neither`),
      );
    }
    const subject = [claim.subjectTr, claim.subjectEn];
    if (subject.some(Boolean) && !subject.every((one) => one?.trim())) errors.push(where(`claim ${claim.id} has only one of subjectTr/subjectEn — both or neither`));
    // It stays on the page after the claim's window has closed, so it may hold nothing that goes stale.
    if (subject.some((one) => /\p{N}/u.test(one ?? ""))) errors.push(where(`claim ${claim.id} has a figure in its subject`));
    // A claim only reaches this array once it's actually asserted (unlike
    // a surface, which can legitimately be an empty-string placeholder
    // while a product is still "research") — so every claim present must
    // carry its full provenance, not just its TR/EN text.
    if (hasTr || hasEn) {
      if (!claim.source) errors.push(where(`claim ${claim.id} missing source`));
      // Both languages, like the statement itself. A caveat present only in
      // Turkish is a caveat an English reader cannot use.
      if (!claim.scopeTr) errors.push(where(`claim ${claim.id} missing scopeTr`));
      if (!claim.scopeEn) errors.push(where(`claim ${claim.id} missing scopeEn`));
      if (!claim.owner) errors.push(where(`claim ${claim.id} missing owner`));
      for (const e of dateErrors(`claim ${claim.id} verifiedAt`, claim.verifiedAt)) {
        errors.push(where(e));
      }
      for (const e of dateErrors(`claim ${claim.id} expiresAt`, claim.expiresAt)) {
        errors.push(where(e));
      }
    }
    // Outside the statement block on purpose: a claim with both statements
    // empty must not skip the state rules (publishableAsPresentTense: true on
    // an empty claim is still a declaration that has to be consistent).
    errors.push(...claimStateErrors(record, claim));
  }

  // WEB-072: a delete-account link is shown to users, so it needs a real shape and a source — never a
  // placeholder. Either both fields or neither.
  if (record.deleteAccountUrl !== undefined || record.deleteAccountSource !== undefined) {
    const url = record.deleteAccountUrl ?? "";
    const ownSitePath = /^\/(?!\/)[A-Za-z0-9\-._~/]*$/.test(url);
    const outsideHttps = /^https:\/\/[A-Za-z0-9.-]+(?:\/[A-Za-z0-9\-._~/]*)?$/.test(url);
    if (!ownSitePath && !outsideHttps) {
      errors.push(where(`deleteAccountUrl "${url}" must be an own-site path or an https address`));
    }
    if (!record.deleteAccountSource?.trim()) errors.push(where("deleteAccountUrl missing deleteAccountSource"));
    // An outside address is only as good as its last check, so it carries the same dated window as a surface;
    // an own-site route is verified by the repository itself (a test pins that the page exists).
    if (outsideHttps) {
      for (const e of dateErrors("deleteAccountVerifiedAt", record.deleteAccountVerifiedAt)) errors.push(where(e));
      for (const e of dateErrors("deleteAccountExpiresAt", record.deleteAccountExpiresAt)) errors.push(where(e));
    }
  }

  if (record.lifecycle === "research") {
    const storeHost = /apps\.apple\.com|play\.google\.com/i;
    if (storeHost.test(record.primaryCta.url)) {
      errors.push(where("research product's primary CTA points at a store URL"));
    }
  }

  return errors;
}

export function validateRegistry(records: ProductPublicRecord[]): string[] {
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const record of records) {
    if (seen.has(record.slug)) errors.push(`duplicate slug "${record.slug}"`);
    seen.add(record.slug);
    errors.push(...validateRecord(record));
  }
  return errors;
}

/** Archived products are excluded from the default grid (roadmap §6) — still reachable directly, just not in the "what we're building" view. */
export function getDefaultVisibleProducts(
  records: ProductPublicRecord[],
): ProductPublicRecord[] {
  return records.filter((r) => r.lifecycle !== "archived");
}

/**
 * Freshness — the runtime half of the split described above. `now` is
 * injected (not read internally) so this stays pure and testable; callers
 * pass `new Date()` at render/script time.
 */
/**
 * The zone every `verifiedAt`/`expiresAt` date is authored and judged in.
 *
 * Declared rather than implicit: the first version compared timestamps, so
 * the verdict silently depended on the server's TZ and the same claim could
 * be lapsed for the build machine and fresh for the reader.
 */
export const SITE_TIME_ZONE = "Europe/Istanbul";

/** Istanbul has kept UTC+3 all year since the autumn of 2016; `site-date-cost.test.ts` turns red if the zone data ever says otherwise. */
const FIXED_OFFSET_FROM = Date.UTC(2017, 0, 1);
const FIXED_OFFSET_MS = 3 * 3_600_000;

/** The calendar date at `instant`, in the site's zone, as YYYY-MM-DD. */
export function siteDate(instant: Date): string {
  // YL-041: no formatter for today's dates. The first one with a time zone makes the browser load its zone data,
  // and the home page asks for the date inside the first tap.
  const time = instant.getTime();
  if (time >= FIXED_OFFSET_FROM) return new Date(time + FIXED_OFFSET_MS).toISOString().slice(0, 10);
  // en-CA formats as YYYY-MM-DD, which is exactly the registry's shape and
  // sorts lexicographically.
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: SITE_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(instant);
}

/**
 * `expiresAt` is "the date after which this must be re-confirmed" (see
 * types.ts), so it is valid THROUGH its own day.
 *
 * Compared as dates, not timestamps. `new Date("2026-08-22")` parses as UTC
 * midnight — 03:00 in Istanbul — so the old comparison made a claim stale at
 * 3am ON its expiry date, turning every documented 30-day window into 29
 * days and 3 hours here and less further west. Comparing YYYY-MM-DD strings
 * in a declared zone leaves no arithmetic to get wrong.
 */
export function isExpired(expiresAt: string, now: Date): boolean {
  return siteDate(now) > expiresAt;
}

/**
 * WEB-072: the delete-account address a visitor may be shown right now. An own-site path always (the route is
 * in this repository); an outside https address only while its dated check window is open (valid through its
 * own expiresAt day, like every other expiry here) — after that it is not shown at all, never a stale link.
 */
export function visibleDeleteAccountUrl(record: ProductPublicRecord, now: Date): string | undefined {
  const url = record.deleteAccountUrl;
  if (!url) return undefined;
  if (url.startsWith("/")) return url;
  if (!record.deleteAccountExpiresAt || isExpired(record.deleteAccountExpiresAt, now)) return undefined;
  return url;
}

export type SurfaceFreshness = {
  surface: ProductPublicRecord["surfaces"][number];
  stale: boolean;
};

/** Per-surface freshness for a record — render layers use this to suppress or flag a stale surface without failing the build. */
export function getSurfaceFreshness(
  record: ProductPublicRecord,
  now: Date,
): SurfaceFreshness[] {
  return record.surfaces.map((surface) => ({
    surface,
    stale: surface.expiresAt ? isExpired(surface.expiresAt, now) : false,
  }));
}

export type ClaimFreshness = {
  claim: ProductPublicRecord["claims"][number];
  stale: boolean;
};

export function getClaimFreshness(record: ProductPublicRecord, now: Date): ClaimFreshness[] {
  return record.claims.map((claim) => ({
    claim,
    stale: claim.expiresAt ? isExpired(claim.expiresAt, now) : false,
  }));
}

/**
 * SEC-WEB-01 — the single gate every render surface asks before it speaks a
 * claim's statement or figure. A claim whose verification window has closed
 * (`expiresAt` passed, in the site's zone — see isExpired) may not be
 * presented in the present tense; surfaces show at most a dated, past-tense
 * "window closed" marker and never narrate the figure. Time-dependent on
 * purpose: the same registry closes the gate by itself as dates pass.
 * Independent of claimState; present-tense eligibility (isPresentTenseEligible)
 * is a further, stricter test layered on top of this one.
 */
export function isClaimPresentable(
  claim: { id?: string; expiresAt?: string },
  now: Date,
): boolean {
  return !(claim.expiresAt && isExpired(claim.expiresAt, now));
}

/** Claims of a record that the gate currently lets through. */
export function listPresentableClaims(record: ProductPublicRecord, now: Date): ProductClaim[] {
  return record.claims.filter((c) => isClaimPresentable(c, now));
}

/** Claims whose window closes within `days` days (inclusive), not yet lapsed. For the build report. */
export function listClaimsExpiringWithin(
  records: ProductPublicRecord[],
  now: Date,
  days: number,
): { slug: string; claimId: string; expiresAt: string }[] {
  const horizon = siteDate(new Date(now.getTime() + days * 86_400_000));
  const out: { slug: string; claimId: string; expiresAt: string }[] = [];
  for (const record of records) {
    for (const claim of record.claims) {
      if (claim.expiresAt && !isExpired(claim.expiresAt, now) && claim.expiresAt <= horizon) {
        out.push({ slug: record.slug, claimId: claim.id, expiresAt: claim.expiresAt });
      }
    }
  }
  return out;
}

/**
 * May this claim be shown in the present tense right now? Fail closed: an
 * undeclared state, a missing flag, an unverified state or a lapsed window
 * each answer no. Only an explicit verified state + an explicit `true` + an
 * open window answers yes.
 */
export function isPresentTenseEligible(claim: ProductClaim, now: Date): boolean {
  if (claim.expiresAt && isExpired(claim.expiresAt, now)) return false;
  if (!claim.claimState || !VERIFIED_CLAIM_STATES.includes(claim.claimState)) return false;
  return claim.publishableAsPresentTense === true;
}

/**
 * Build gate: every claim whose window is still open must DECLARE its state
 * and its present-tense flag. This is the only time-dependent registry check,
 * and it can only relax over time (a claim that lapses stops being checked —
 * it already renders as unverified), so it cannot turn "nobody re-verified
 * this" into a red build — the reason validateRecord stays date-free (see the
 * header). Lapsed legacy claims are listed by `listUndeclaredLapsedClaims`
 * instead, for the report, not the gate.
 */
export function validateClaimStateDeclared(records: ProductPublicRecord[], now: Date): string[] {
  const errors: string[] = [];
  for (const record of records) {
    for (const claim of record.claims) {
      const out = (msg: string) => `${record.slug}: claim ${claim.id} ${msg}`;
      // Not time-dependent: the home overlay, StatCards and case studies read
      // claims[] directly (not through presentClaims) and judge only freshness,
      // so a planned/prototype/unknown claim there would be shown as current.
      // Until those surfaces filter by isPresentTenseEligible (WEB-P0-03),
      // such facts live in status labels, not in claims[].
      if (claim.claimState && !VERIFIED_CLAIM_STATES.includes(claim.claimState)) {
        errors.push(
          out(
            `is ${claim.claimState}; keep planned/prototype/unknown facts out of claims[] (status labels) until every claim consumer filters by isPresentTenseEligible`,
          ),
        );
      }
      if (claim.expiresAt && isExpired(claim.expiresAt, now)) continue;
      if (!claim.claimState) errors.push(out("has an open verification window but no claimState"));
      if (typeof claim.publishableAsPresentTense !== "boolean") {
        errors.push(out("has an open verification window but no publishableAsPresentTense"));
      }
    }
  }
  return errors;
}

/**
 * SEC-WEB-01b — the claim shape of the published portfolio-registry.json.
 * A claim the gate (`isClaimPresentable`) refuses at `now` keeps its identity,
 * provenance and dates (`id`, `claimState`, `source`, `verifiedAt`,
 * `expiresAt`) but loses what would narrate it: statements and scope
 * (`scopeTr`/`scopeEn`, which restate the figure's window and basis) are
 * emptied, `figures`/`figureWords` dropped, `publishableAsPresentTense` forced false,
 * and `presentation: "withheld"` marks it. Presentable claims are returned untouched (same object).
 */
export type ExportedClaim = ProductClaim & {
  presentation?: "withheld";
  withheldReason?: "verification-window-closed";
};

export function withholdIfLapsed(claim: ProductClaim, now: Date): ExportedClaim {
  if (isClaimPresentable(claim, now)) return claim;
  // Dropped on purpose: the statement text, the asserted figures and the word forms.
  const { figures: _figures, figureWords: _figureWords, ...rest } = claim;
  void _figures;
  void _figureWords;
  return {
    ...rest,
    statementTr: "",
    statementEn: "",
    // Scope text describes the withheld figure ("69-day/1,225-race aggregate"),
    // so it narrates the claim as much as the statement does (founder 2a).
    scopeTr: "",
    scopeEn: "",
    publishableAsPresentTense: false,
    presentation: "withheld",
    withheldReason: "verification-window-closed",
  };
}

export const REGISTRY_EXPORT_SCHEMA = {
  version: 2,
  notes:
    "asOf is the site-zone date (Europe/Istanbul) this file was generated for. For every claim whose expiresAt is before asOf, the exporter removes the narration: statementTr, statementEn, scopeTr and scopeEn are empty strings, figures and figureWords are removed, publishableAsPresentTense is false, presentation is \"withheld\" and withheldReason is \"verification-window-closed\"; id, subjectTr, subjectEn (the topic only, never a statement or a figure), claimState, source, owner, verifiedAt and expiresAt are kept. The file can go stale after asOf (a claim can lapse after the build): a consumer MUST NOT show a claim statement or figure when expiresAt < today (site zone) and must treat presentation \"withheld\" as no statement. CI (export-public-registry --check) fails when a claim lapsed after asOf while the file still carries its statement; fix: regenerate with `npm run export:registry` and commit. storeAddresses lists, per product and store, the addresses a store holds per language as read on verifiedAt: a field is {state:\"set\",url} (an address was read) or {state:\"empty\"} (the field was read and is empty). A record with notRead true means that store was not read at all (no languages, no version, no dates): it says nothing about whether the store has addresses, and a consumer must show neither \"available\" nor \"not available\" for it. In storeAddresses, a field is state set (an address), empty (read and empty) or notRecorded (a mail address, not a page); a consumer shows an address for set and nothing for the other two; a store with notRead true was not read.",
} as const;

/** Pure: the exact JSON object written to public/portfolio-registry.json for `now`. */
export function buildRegistryExport(
  records: ProductPublicRecord[],
  now: Date,
  storeAddresses: StoreAddressRead[] = storeAddressReads,
) {
  return {
    generatedAt: "static", // content is a function of source data + asOf, never of the wall clock at write time
    asOf: siteDate(now),
    schema: REGISTRY_EXPORT_SCHEMA,
    products: records.map((r) => ({ ...r, claims: r.claims.map((c) => withholdIfLapsed(c, now)) })),
    // YL-022a: store address reads, exported as written (no narration, so nothing to withhold).
    storeAddresses,
  };
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Noon in the site zone for a YYYY-MM-DD day (Istanbul is fixed UTC+3). Null when not a real date. */
export function dateFromAsOf(day: string): Date | null {
  if (!ISO_DAY.test(day)) return null;
  const d = new Date(`${day}T12:00:00+03:00`);
  return Number.isNaN(d.getTime()) || siteDate(d) !== day ? null : d;
}

/**
 * SEC-WEB-01b — `export-public-registry --check`. Errors: unparsable/invalid
 * or future asOf; a claim that lapsed AFTER the file's asOf (the
 * file would keep publishing its statement); any other byte difference.
 * Warning only: asOf behind today with no claim lapsed in between.
 */
export function checkRegistryExport(
  existing: string,
  records: ProductPublicRecord[],
  now: Date,
  storeAddresses: StoreAddressRead[] = storeAddressReads,
): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  let parsed: { asOf?: unknown };
  try {
    parsed = JSON.parse(existing) as { asOf?: unknown };
  } catch {
    return { errors: ["public/portfolio-registry.json is not valid JSON — run `npm run export:registry`."], warnings };
  }
  const asOf = parsed.asOf;
  const asOfDate = typeof asOf === "string" ? dateFromAsOf(asOf) : null;
  if (typeof asOf !== "string" || !asOfDate) {
    return { errors: ["file has no valid asOf (YYYY-MM-DD) — run `npm run export:registry`."], warnings };
  }
  const today = siteDate(now);
  if (asOf > today) {
    return { errors: [`asOf ${asOf} is in the future (today ${today}) — run \`npm run export:registry\`.`], warnings };
  }
  for (const record of records) {
    for (const claim of record.claims) {
      if (!claim.expiresAt) continue;
      if (!isExpired(claim.expiresAt, asOfDate) && isExpired(claim.expiresAt, now)) {
        errors.push(
          `portfolio-registry.json bayat: claim ${claim.id} ${claim.expiresAt} tarihinde doldu (asOf ${asOf}); \`npm run export:registry\` ile yeniden üret ve commit'le.`,
        );
      }
    }
  }
  if (errors.length) return { errors, warnings };
  const expected = `${JSON.stringify(buildRegistryExport(records, asOfDate, storeAddresses), null, 2)}\n`;
  if (existing !== expected) {
    errors.push("public/portfolio-registry.json is stale — run `npm run export:registry` and commit the result.");
  } else if (asOf < today) {
    warnings.push(`asOf ${asOf} is behind ${today}; no claim has lapsed since. Consumers must still filter by expiresAt.`);
  }
  return { errors, warnings };
}

/**
 * YL-022a — the addresses a store holds for a product, per language, as read on one day.
 * A field is `set` (an address was read) , `empty` (read and empty) or `notRecorded` (a mail address, not a page). A store nobody read
 * (Google Play) is `notRead: true` with no languages, and is never filled from another store. A visitor never
 * sees `empty` or `notRead` as "available" or "not available": `storeAddressForVisitor` gives a link or nothing.
 */
export type StoreAddressField = "privacyPolicy" | "privacyChoices" | "support" | "marketing";
export const STORE_ADDRESS_FIELDS: readonly StoreAddressField[] = ["privacyPolicy", "privacyChoices", "support", "marketing"];
export type StoreAddressValue = { state: "set"; url: string } | { state: "empty" } | { state: "notRecorded" };
export type StoreAddressRead = {
  product: string;
  store: "apple" | "google-play";
  /** Live version read from the store; null when the store was not read. */
  liveVersion: string | null;
  /** Storefront countries the lookup covered. Not the full country list. */
  countriesRead: string[];
  /** Language key: the site's path name (LifeOS: the store's own code). Empty for a store that was not read. */
  languages: Record<string, Record<StoreAddressField, StoreAddressValue>>;
  /** The whole store was not read. */
  notRead?: true;
  source: string;
  /** Date of the read and end of its window. Null exactly when `notRead`: nothing was verified, so no date. */
  verifiedAt: string | null;
  expiresAt: string | null;
};

export function storeAddressForVisitor(
  read: StoreAddressRead,
  language: string,
  field: StoreAddressField,
): { kind: "link"; url: string } | { kind: "none" } {
  const value = read.notRead ? undefined : read.languages[language]?.[field];
  return value?.state === "set" ? { kind: "link", url: value.url } : { kind: "none" };
}

export function storeAddressErrors(reads: StoreAddressRead[]): string[] {
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const r of reads) {
    const where = `${r.product}/${r.store}`;
    if (seen.has(where)) errors.push(`duplicate store address read ${where}`);
    seen.add(where);
    if (r.notRead) {
      if (r.verifiedAt !== null || r.expiresAt !== null) errors.push(`${where}: a store that was not read carries no date`);
    } else {
      for (const e of dateErrors(`${where} verifiedAt`, r.verifiedAt ?? undefined)) errors.push(e);
      for (const e of dateErrors(`${where} expiresAt`, r.expiresAt ?? undefined)) errors.push(e);
    }
    if (!r.source.trim()) errors.push(`${where} missing source`);
    const langs = Object.entries(r.languages);
    if (r.notRead) {
      if (r.store !== "google-play" || langs.length > 0 || r.liveVersion !== null || r.countriesRead.length > 0) {
        errors.push(`${where}: a store that was not read carries no language, version or country`);
      }
    } else if (langs.length === 0) {
      errors.push(`${where}: a read store has at least one language`);
    }
    for (const [lang, fields] of langs) {
      for (const f of STORE_ADDRESS_FIELDS) {
        const v = fields[f];
        if (!v) errors.push(`${where}/${lang} missing field ${f}`);
        else if (v.state === "set" && !/^(\/(?!\/)[A-Za-z0-9\-._~/]*|https:\/\/[A-Za-z0-9.-]+(\/[A-Za-z0-9\-._~/]*)?)$/.test(v.url)) {
          errors.push(`${where}/${lang}/${f}: bad address "${v.url}"`);
        }
      }
    }
  }
  return errors;
}

/** Lapsed claims that never declared a state — surfaced in reports, never failing the build. */
export function listUndeclaredLapsedClaims(
  records: ProductPublicRecord[],
  now: Date,
): { slug: string; claimId: string; expiresAt: string }[] {
  const out: { slug: string; claimId: string; expiresAt: string }[] = [];
  for (const record of records) {
    for (const claim of record.claims) {
      if (claim.expiresAt && isExpired(claim.expiresAt, now) && !claim.claimState) {
        out.push({ slug: record.slug, claimId: claim.id, expiresAt: claim.expiresAt });
      }
    }
  }
  return out;
}
