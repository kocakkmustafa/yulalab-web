import type { Locale, ProductPublicRecord } from "@/lib/types";
import { text } from "@/lib/localized";
import type { PresentedClaim } from "@/lib/proof";
import { SourceStamp } from "./SourceStamp";

type Claim = ProductPublicRecord["claims"][number];

/**
 * One public claim, as a dated evidence stamp and nothing else (WEB-180-B).
 *
 * The site is served fully static, so whatever this card prints is frozen at
 * build time. A "valid now" sentence or figure would turn into a false
 * statement the day its verification window closes, with nobody rebuilding the
 * page. With the `claim` prop the card therefore carries only two facts that
 * stay true forever: how the claim was established (the evidence kind, in
 * words) and the date it was last verified. Above them stands the subject, which
 * names the topic and claims nothing (YL-092). The statement, figure, scope and
 * source link live only in the registry (`/portfolio-registry.json`). This
 * form never reads the clock; /transparency uses it.
 *
 * The `presented` form is the legacy, clock-aware card used only by
 * ClaimsSection (not rendered by any page today); it is unchanged.
 */
export function ProofCard(props: { claim: Claim; locale: Locale } | { presented: PresentedClaim; locale: Locale }) {
  if ("claim" in props) {
    const { subjectTr, subjectEn } = props.claim;
    return (
      <li className="glass p-6 h-full">
        {subjectTr && subjectEn ? <p className="text-[15px] leading-[1.6] text-ink-100 break-words">{text(props.locale, subjectTr, subjectEn)}</p> : null}
        <SourceStamp
          evidenceKind={props.claim.evidenceKind}
          verifiedAt={props.claim.verifiedAt}
          source=""
          locale={props.locale}
        />
      </li>
    );
  }
  return <PresentedProofCard presented={props.presented} locale={props.locale} />;
}

function PresentedProofCard({
  presented,
  locale,
}: {
  presented: PresentedClaim;
  locale: Locale;
}) {
  const { claim } = presented;
  const lapsed = presented.kind === "lapsed";
  const redact = lapsed;
  const statement = redact ? "" : text(locale, claim.statementTr, claim.statementEn);

  return (
    <li
      className="glass p-6 h-full"
      style={lapsed ? { borderColor: "rgba(251,191,36,0.28)" } : undefined}
    >
      {redact ? null : (
        <p
          className={`text-[15px] leading-[1.7] ${lapsed ? "text-ink-300" : "text-ink-100"}`}
        >
          {statement}
        </p>
      )}
      <SourceStamp
        evidenceKind={claim.evidenceKind}
        verifiedAt={claim.verifiedAt}
        source={redact ? "" : claim.source}
        scope={redact ? undefined : text(locale, claim.scopeTr, claim.scopeEn)}
        locale={locale}
        expiredOn={lapsed ? presented.expiredOn : undefined}
      />
    </li>
  );
}
