/**
 * Meta-description builder for the product pages (WEB-025, reworked in WEB-090). A search snippet
 * shows roughly 120–160 characters; the product taglines are under 50, which left the snippet to
 * the engine's guess. The text always comes from the product's own localized description, so no
 * claim is written twice: this function only chooses where to stop.
 *
 * WEB-090 rules:
 *  - The snippet is built from WHOLE sentences. A word-break cut with "…" is the last resort, used
 *    only when no whole-sentence snippet of a sensible length exists (it used to be the common case:
 *    43 of 98 product/locale descriptions ended in "…").
 *  - Extension never repeats itself. Dense scripts (ja, zh-Hans) often fall short of the window, and
 *    gluing the `fallback` texts on whole made the same sentence appear twice ("アカウントは不要です。"
 *    in the description and again in the short text). Fallback sentences are taken one at a time,
 *    least-redundant first, and only when most of their character trigrams are new.
 */
export const META_DESCRIPTION_MIN = 120;
export const META_DESCRIPTION_MAX = 160;
/** A whole-sentence snippet at least this long is kept as is rather than replaced by an ellipsis cut. */
export const META_DESCRIPTION_FLOOR = 90;
/**
 * Dense scripts (Han, kana) carry about twice the meaning per character and render about twice as wide,
 * so their lower bound is 60 characters (≈120 Latin-width units) instead of 120; padding them to 120 is
 * what produced the repeated sentences. The ceiling stays 160.
 */
export const META_DESCRIPTION_DENSE_MIN = 60;
/** A fallback sentence is skipped when more than this share of its trigrams is already in the text. */
const REDUNDANT_SHARE = 0.2;
const DENSE_SCRIPT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
export const isDenseScript = (value: string) => DENSE_SCRIPT.test(value);

const SOFT_BREAK = /[\s,;:、，；：]/;
// Terminators: CJK 。！？, Devanagari danda ।॥, Arabic ؟ (all end a sentence wherever they stand), and
// Latin .!? only before whitespace or the end (so "2.0" and "App Store." mid-token stay whole).
const HARD_END = /[。！？।॥؟]/;
const SOFT_END = /[.!?]/;

const squash = (value: string) => value.replace(/\s+/g, " ").trim();

function sentences(value: string): string[] {
  const text = squash(value);
  const out: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (HARD_END.test(char) || (SOFT_END.test(char) && (i + 1 === text.length || /\s/.test(text[i + 1])))) {
      out.push(text.slice(start, i + 1).trim());
      start = i + 1;
    }
  }
  if (start < text.length) out.push(text.slice(start).trim());
  return out.filter(Boolean);
}

const trigrams = (value: string): Set<string> => {
  const flat = value.toLowerCase().replace(/[\s\p{P}]+/gu, "");
  const out = new Set<string>();
  for (let i = 0; i + 3 <= flat.length; i += 1) out.add(flat.slice(i, i + 3));
  return out;
};

/** Share of `candidate`'s trigrams already present in `existing` (0 = all new, 1 = all repeated). */
function redundancy(candidate: string, existing: Set<string>): number {
  const grams = trigrams(candidate);
  if (grams.size === 0) return 1;
  let seen = 0;
  for (const gram of grams) if (existing.has(gram)) seen += 1;
  return seen / grams.size;
}

const join = (parts: readonly string[]) => parts.join(" ").replace(/([。！？]) /g, "$1").trim();

function ellipsisCut(text: string): string {
  if (text.length <= META_DESCRIPTION_MAX) return text;
  let cut = -1;
  for (let i = META_DESCRIPTION_MAX - 2; i >= META_DESCRIPTION_MIN; i -= 1) {
    if (SOFT_BREAK.test(text[i])) {
      cut = i;
      break;
    }
  }
  if (cut < 0) cut = META_DESCRIPTION_MAX - 1;
  return `${text.slice(0, cut).replace(/[\s,;:、，；：]+$/, "")}…`;
}

/**
 * `primary` is kept as whole sentences up to the 160-character ceiling. If that is shorter than the
 * 120-character window, sentences from the `fallback` texts that add new information are appended
 * (whole, least-repeated first) while they fit. If the result is still shorter than the floor (or
 * `primary` opens with a single sentence longer than the ceiling) the text is cut at the last
 * word/clause break with an ellipsis, as before.
 */
export function metaDescription(primary: string, fallback: string | readonly string[] = ""): string {
  const own = squash(primary);
  const dense = isDenseScript(own);
  const min = dense ? META_DESCRIPTION_DENSE_MIN : META_DESCRIPTION_MIN;
  const floor = dense ? META_DESCRIPTION_DENSE_MIN : META_DESCRIPTION_FLOOR;
  if (own.length >= min && own.length <= META_DESCRIPTION_MAX) return own;

  const ownSentences = sentences(own);
  const chosen: string[] = [];
  for (const sentence of ownSentences) {
    if (join([...chosen, sentence]).length > META_DESCRIPTION_MAX) break;
    chosen.push(sentence);
  }
  const leftover = chosen.length < ownSentences.length;

  if (join(chosen).length < min) {
    const pool = (typeof fallback === "string" ? [fallback] : fallback).flatMap(sentences);
    while (join(chosen).length < min) {
      const seen = trigrams(join(chosen));
      let best: { sentence: string; share: number } | undefined;
      for (const sentence of pool) {
        if (chosen.includes(sentence) || join([...chosen, sentence]).length > META_DESCRIPTION_MAX) continue;
        const share = redundancy(sentence, seen);
        if (share <= REDUNDANT_SHARE && (!best || share < best.share)) best = { sentence, share };
      }
      if (!best) break;
      chosen.push(best.sentence);
    }
  }

  const text = join(chosen);
  if (text.length >= floor) return text;

  // Whole sentences are too short and `primary` has more text that did not fit as a sentence (one
  // long sentence, or a short one followed by a long one): the word-break cut, with an ellipsis.
  if (leftover) return ellipsisCut(own);
  // All of `primary` is already in, and nothing new is left to add: a short snippet beats a repeated one.
  return text;
}
