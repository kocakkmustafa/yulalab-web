import { publicRegistry } from "@/data/public-registry";
import { projects } from "@/data/projects";
import { SUPPORTED_LOCALES } from "@/i18n/locales";
import { UTM_FIELDS, storedTag, type UtmField } from "./campaign-tags";
import { FIRST_PARTY_HOSTS, categoryForHost } from "./host-category";
import type { TargetCategory } from "./host-category";
import { isCounted } from "./pages";

/**
 * The complete funnel vocabulary (roadmap §8.1). This is an allowlist, not
 * a suggestion: the API route rejects anything outside it. A closed
 * vocabulary is what makes "no raw message, name, email, health, finance,
 * prompt or product user data enters an event" enforceable rather than
 * aspirational — there is simply nowhere for such a value to go.
 */
export const EVENT_NAMES = [
  "home_primary_cta",
  "products_filter_changed",
  "product_view",
  "product_primary_cta",
  "store_outbound",
  "demo_request_started",
  "demo_request_submitted",
  "case_study_view",
  "case_study_cta",
  "studio_view",
  "studio_application_started",
  "studio_application_submitted",
  "support_outbound",
  // WEB-P1-03 funnel steps: home "view", lead form "started" / "submitted".
  "home_view",
  "lead_form_started",
  "lead_form_submitted",
] as const;

export type EventName = (typeof EVENT_NAMES)[number];

/**
 * Bumped only when the stored shape changes meaningfully. Stored per row so
 * a later aggregation can tell v1 rows from v2 rows instead of silently
 * averaging two different definitions of the same funnel step.
 */
export const EVENT_VERSION = 1;

/**
 * Single source of truth is the routing list: an event recorded for a locale
 * the site serves must never need a second list to be kept in step.
 * `db/migrations/0006_funnel_events_locales.sql` carries the same values and
 * `tests/target-rule-parity.test.ts` fails if they drift.
 */
export const LOCALES = SUPPORTED_LOCALES;
export type EventLocale = (typeof LOCALES)[number];

// Exactly the three values categoryForHost() can return. "demo" and
// "support" were carried over from the roadmap's prose and were
// unreachable: the enum accepted them, the CHECK accepted them, and nothing
// could ever produce them — a vocabulary wider than the code is a vocabulary
// that invites a hand-written value back in.
export const TARGET_CATEGORIES = ["store", "web", "internal"] as const;
export type { TargetCategory };

/** Events that are meaningless without somewhere they sent the visitor. */
const TARGET_REQUIRED: ReadonlySet<string> = new Set(["store_outbound", "support_outbound"]);

/**
 * Events that describe something happening *on* the site. A target here
 * would mean the caller is mislabelling a navigation as an interaction,
 * which would inflate outbound counts — the one number this whole task
 * exists to measure honestly.
 */
const TARGET_FORBIDDEN: ReadonlySet<string> = new Set([
  "products_filter_changed",
  "product_view",
  "case_study_view",
  "studio_view",
  "demo_request_started",
  "demo_request_submitted",
  "studio_application_started",
  "studio_application_submitted",
  "home_view",
  "lead_form_started",
  "lead_form_submitted",
]);

/** UTM values are machine tokens, never prose. */
const UTM_PATTERN = /^[A-Za-z0-9_\-.]{1,64}$/;

/** Opaque client-generated token: 32 lowercase hex chars. Never stored raw. */
const SESSION_PATTERN = /^[a-f0-9]{32}$/;

/**
 * A site-relative route path and nothing else: slug characters, slashes,
 * dots for extensions. No spaces, no `@`, no punctuation prose needs, no
 * query, no fragment, no control characters — so a sentence, an email
 * address, a forged log line or a NUL byte cannot be a page path. 128 chars
 * is comfortably longer than the deepest route the site generates.
 */
export const PAGE_PATTERN = "^/[A-Za-z0-9/_.-]{0,127}$";

/** Generous for a real store/product URL, far below anything worth storing. */
const MAX_TARGET_LENGTH = 512;

export const ALLOWED_FIELDS = new Set([
  "v",
  "event",
  "locale",
  "page",
  "product",
  "target",
  "targetCategory",
  "session",
  ...UTM_FIELDS,
]);

export type EventPayload = {
  v: number;
  event: EventName;
  locale: EventLocale;
  page: string;
  product?: string;
  target?: string;
  targetCategory?: TargetCategory;
  session: string;
  source?: string;
  medium?: string;
  campaign?: string;
  content?: string;
};

/**
 * The one rule for a stored outbound URL, shared with the database.
 *
 * `db/migrations/0001_attribution.sql` carries this pattern character for
 * character, and `tests/target-rule-parity.test.ts` fails if the two ever
 * drift. They already had: the app accepted `@` in a path while the CHECK
 * rejected it, so a perfectly real repo URL
 * (`https://youtube.com/@burunfarki`) would have passed validation and then
 * died as a 503 on a constraint violation. Two copies of a rule is one rule
 * and one bug waiting.
 *
 * `%` and `+` are excluded deliberately. Stripping the query string closed
 * the obvious leak, but the PATH was still verbatim — so
 * `/%73%6f%6d%65%6f%6e%65%40...` decoded to an email address and stored,
 * which is the same defect one encoding layer down. `@` goes too: it is
 * what makes `/kaan@example.com` a path. Handle-style URLs
 * (`youtube.com/@name`) are therefore not trackable, which costs nothing —
 * social links are deliberately outside the funnel — and now fails as a
 * clean 400 rather than a database error.
 */
export const TARGET_URL_PATTERN = "^https://[A-Za-z0-9.-]+(/[A-Za-z0-9/_.~-]*)?$";

/** Origin + pathname, discarding query and fragment. */
export function normaliseTarget(raw: string): string {
  const url = new URL(raw);
  return `${url.origin}${url.pathname}`;
}

// categoryForHost lives in ./host-category (no registry import) so the browser
// client can use it without bundling claim text (WEB-180-F2); re-exported here.
export { categoryForHost };

export type ParseResult =
  | { ok: true; value: EventPayload }
  | { ok: false; reason: string };

/**
 * Outbound hosts are derived from the public registry rather than hardcoded,
 * for the same reason store URLs were centralised in Y-P0-003: two lists
 * drift, one does not. It is also a security boundary — without it the
 * endpoint is an open logging relay that will record any URL a stranger
 * posts at it.
 */
export function outboundHostAllowlist(): Set<string> {
  const hosts = new Set<string>(FIRST_PARTY_HOSTS);
  const add = (raw: string | null | undefined) => {
    if (!raw) return;
    try {
      hosts.add(new URL(raw).host);
    } catch {
      // Relative paths (e.g. "/privacy/lifeos") are first-party by
      // construction and already covered above.
    }
  };
  for (const record of publicRegistry) {
    for (const surface of record.surfaces) add(surface.url);
    add(record.primaryCta.url);
    add(record.privacyUrl);
    add(record.supportUrl);
  }
  // ProjectConfig.links is the OTHER place outbound URLs still live —
  // social profiles and per-product sites that never made it into the
  // registry (the known Y-P0-003 leftover, tracked for Y-P1-001). Reading
  // both is not belt-and-braces; measured against a real browser, the
  // registry alone once rejected a project-owned CTA with a 400, because
  // that destination existed only in this list. Collapse this loop into
  // the one above when the two sources become one.
  for (const project of projects) {
    for (const link of project.links) add(link.href);
  }
  return hosts;
}

/** An App Store address is the same app in every country and spelling: only its number counts. */
function targetKey(url: URL): string {
  const app = url.host === "apps.apple.com" ? /\/id(\d+)\/?$/.exec(url.pathname)?.[1] : undefined;
  return app ? `app:${app}` : `${url.origin}${url.pathname}`.replace(/\/$/, "");
}

/**
 * YL-079: a known host is not enough, its path could still carry a name. Only an address that we publish ourselves is
 * stored, and it is stored as we publish it, never as it was sent.
 */
const PUBLISHED_TARGETS = new Map(
  [...publicRegistry.flatMap((record) => record.surfaces.map((surface) => surface.url)),
    ...projects.flatMap((project) => project.links.map((link) => link.href))]
    .filter((address): address is string => Boolean(address?.startsWith("https://")))
    .map((address) => [targetKey(new URL(address)), normaliseTarget(address)]),
);

const PRODUCT_SLUGS = new Set(publicRegistry.map((record) => record.slug));

function fail(reason: string): ParseResult {
  return { ok: false, reason };
}

/**
 * Validates one incoming event.
 *
 * Unknown fields are REJECTED rather than stripped. Stripping would accept
 * the request and quietly discard whatever was sent, which is the worse
 * failure: a caller that accidentally attaches an email address gets a 202
 * and believes the data was handled, and nobody ever learns the field
 * existed. A 400 is loud, and — importantly — the reason is a fixed string:
 * neither the key nor the value is echoed, because the key is attacker-chosen
 * text and this reason is returned in the 400 body (WEB-136).
 */
export function parseEventPayload(input: unknown): ParseResult {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return fail("payload must be an object");
  }
  const body = input as Record<string, unknown>;

  for (const key of Object.keys(body)) {
    if (!ALLOWED_FIELDS.has(key)) return fail("unknown field");
  }

  if (body.v !== EVENT_VERSION) return fail(`unsupported event version`);

  if (typeof body.event !== "string" || !(EVENT_NAMES as readonly string[]).includes(body.event)) {
    return fail("unknown event name");
  }
  const event = body.event as EventName;

  if (typeof body.locale !== "string" || !(LOCALES as readonly string[]).includes(body.locale)) {
    return fail("locale must be a supported site locale");
  }

  // Rejecting unknown FIELDS is not the same as constraining the VALUES of
  // known ones — a distinction this validator originally missed, so
  // `page: "/kaan@example.com is my email"` was accepted and stored while
  // the privacy page claimed such data "technically cannot" enter. A route
  // path is a machine token; anything that is not one is not a page.
  if (typeof body.page !== "string" || !new RegExp(PAGE_PATTERN).test(body.page)) {
    return fail("page must be a site-relative route path");
  }
  if (body.page.includes("//")) {
    return fail("page must not contain a protocol-relative prefix");
  }
  if (body.page.includes("..")) {
    // Never a real route, and cheap to refuse.
    return fail("page must not contain a traversal segment");
  }

  if (body.product !== undefined) {
    if (typeof body.product !== "string" || !PRODUCT_SLUGS.has(body.product)) {
      return fail("product must be a slug published in the public registry");
    }
  }

  if (body.session === undefined) return fail("session token required");
  if (typeof body.session !== "string" || !SESSION_PATTERN.test(body.session)) {
    return fail("session token has the wrong shape");
  }

  for (const field of UTM_FIELDS) {
    const value = body[field];
    if (value === undefined) continue;
    if (typeof value !== "string" || !UTM_PATTERN.test(value)) {
      return fail(`${field} must be a short token of [A-Za-z0-9_-.]`);
    }
  }

  const hasTarget = body.target !== undefined;
  let target: string | undefined;
  if (TARGET_REQUIRED.has(event) && !hasTarget) {
    return fail(`event ${event} requires a target`);
  }
  if (TARGET_FORBIDDEN.has(event) && hasTarget) {
    return fail(`event ${event} must not carry a target`);
  }

  if (hasTarget) {
    if (typeof body.target !== "string") return fail("target must be a URL string");
    let url: URL;
    try {
      url = new URL(body.target);
    } catch {
      return fail("target must be an absolute URL");
    }
    if (url.protocol !== "https:") return fail("target must be https");
    if (body.target.length > MAX_TARGET_LENGTH) return fail("target too long");
    if (!outboundHostAllowlist().has(url.host)) {
      return fail("target host is not published in the public registry");
    }
    // Checked against the value that will actually be STORED, not against
    // what arrived — otherwise the rule describes a string the database
    // never sees.
    const normalised = normaliseTarget(body.target);
    if (!new RegExp(TARGET_URL_PATTERN).test(normalised)) {
      return fail("target path may only contain route characters");
    }
    if (normalised.length > MAX_TARGET_LENGTH) return fail("target too long");
    if (
      typeof body.targetCategory !== "string" ||
      !(TARGET_CATEGORIES as readonly string[]).includes(body.targetCategory)
    ) {
      return fail("targetCategory required alongside target");
    }
    target = PUBLISHED_TARGETS.get(targetKey(url));
    if (!target) return fail("target is not an address we publish");
  } else if (body.targetCategory !== undefined) {
    return fail("targetCategory without a target");
  }

  // Last, so that the reasons above stay as precise as they were. Closed lists on both sides: a page is one of our
  // own addresses and a product page names a product we publish, so no name or number of a person fits in.
  if (!isCounted(event, body.page)) return fail("event is not counted on this page");
  const tag = (field: UtmField) =>
    body[field] === undefined ? undefined : storedTag(field, body[field] as string);

  return {
    ok: true,
    value: {
      v: EVENT_VERSION,
      event,
      locale: body.locale as EventLocale,
      page: body.page,
      product: body.product as string | undefined,
      // The address as we publish it: no query, fragment or spelling of the sender.
      target,
      // Derived, not trusted (see categoryForHost).
      targetCategory: target ? categoryForHost(new URL(target).host) : undefined,
      session: body.session,
      source: tag("source"),
      medium: tag("medium"),
      campaign: tag("campaign"),
      content: tag("content"),
    },
  };
}
