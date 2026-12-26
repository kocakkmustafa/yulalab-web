import type { ExperienceClaim } from "@/components/experience/types";
import { evidenceKindLabel } from "@/components/common/SourceStamp";
import { keepDates } from "@/lib/locale-format";
import { text } from "@/lib/localized";
import { isClaimPresentable } from "@/lib/public-registry";
import { presentClaims } from "@/lib/proof";
import type { Locale, ProductPublicRecord } from "@/lib/types";

/** The journey shows a source only when it is a public address; anything else is not sent to the browser. */
const isPublicSource = (source: string) => /^https?:\/\//.test(source);

/**
 * Registry claims as the home experience receives them (SEC-WEB-01).
 *
 * A claim whose verification window has closed at `now` is sent REDACTED:
 * no figure, statement, scope or source — only its dates and evidence kind,
 * flagged `withheld`, so the overlay can show a dated "window closed" marker
 * and the layout does not change. Prose and provenance for a presentable
 * claim still travel as one indivisible record.
 *
 * WEB-P0-03d: the kind comes from `presentClaims`. A claim it WITHHOLDS
 * (declared planned/prototype/unknown, or not eligible for the present tense)
 * never reaches the journey at all, so every count the overlay and the
 * journey derive from `claims.length` counts only claims that may be spoken.
 */
export function toExperienceClaims(
  record: ProductPublicRecord,
  locale: Locale,
  now: Date,
): ExperienceClaim[] {
  const kinds = new Map(presentClaims(record, now).map((p) => [p.claim.id, p.kind]));
  return record.claims.filter((claim) => kinds.get(claim.id) !== "withheld").map((claim) => {
    const presentable = isClaimPresentable(claim, now);
    return {
      id: claim.id,
      figure: presentable ? (claim.figures?.join(" · ") ?? null) : null,
      statement: presentable ? keepDates(text(locale, claim.statementTr, claim.statementEn), locale) : "",
      evidenceKind: claim.evidenceKind,
      evidenceLabel: evidenceKindLabel(claim.evidenceKind, locale),
      source: presentable && isPublicSource(claim.source) ? claim.source : "",
      scope: presentable ? keepDates(text(locale, claim.scopeTr, claim.scopeEn), locale) : "",
      verifiedAt: claim.verifiedAt,
      expiresAt: claim.expiresAt,
      // Present only when set, so presentable claims are byte-identical to before.
      ...(presentable ? {} : { withheld: true }),
    };
  });
}
