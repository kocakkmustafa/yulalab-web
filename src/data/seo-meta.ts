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
 * Dense scripts (Han, kana, Hangul) render at full width: Google's ≈920 px desktop snippet shows about
 * 80–100 of their characters against ≈155–160 Latin ones (WEB-090 review of PR #167). Their window is
 * therefore 50–90 characters (floor 40), not 120–160; the old 160 ceiling let search engines cut zh/ja/ko
 * snippets with their own "…" and padding them to 120 is what produced the repeated sentences.
 */
export const META_DESCRIPTION_DENSE_MIN = 50;
export const META_DESCRIPTION_DENSE_MAX = 90;
export const META_DESCRIPTION_DENSE_FLOOR = 40;
/** A fallback sentence is skipped when more than this share of its trigrams is already in the text. */
const REDUNDANT_SHARE = 0.2;
/** Approved sentences of the same entry that only the search description may add, keyed by its short primary text. */
const SEARCH_ONLY_FALLBACK: Readonly<Record<string, string>> = {
  "Ajanlarını kurup yönettiğin yer: web'de, iPhone'da ve Mac'in komut satırında.":
    "Bugün web'de, iOS'ta ve komut satırında (Mac). Masaüstü ve Android yakında.",
};
const DENSE_SCRIPT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
export const isDenseScript = (value: string) => DENSE_SCRIPT.test(value);

interface Window {
  min: number;
  max: number;
  floor: number;
}
const LATIN_WINDOW: Window = { min: META_DESCRIPTION_MIN, max: META_DESCRIPTION_MAX, floor: META_DESCRIPTION_FLOOR };
const DENSE_WINDOW: Window = { min: META_DESCRIPTION_DENSE_MIN, max: META_DESCRIPTION_DENSE_MAX, floor: META_DESCRIPTION_DENSE_FLOOR };
/** The length window that applies to `value` (dense scripts are measured in their own, narrower window). */
export const metaWindow = (value: string): Readonly<Window> => (isDenseScript(value) ? DENSE_WINDOW : LATIN_WINDOW);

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

function ellipsisCut(text: string, win: Window): string {
  if (text.length <= win.max) return text;
  let cut = -1;
  for (let i = win.max - 2; i >= win.min; i -= 1) {
    if (SOFT_BREAK.test(text[i])) {
      cut = i;
      break;
    }
  }
  if (cut < 0) cut = win.max - 1;
  return `${text.slice(0, cut).replace(/[\s,;:、，；：]+$/, "")}…`;
}

/**
 * `primary` is kept as whole sentences up to the window's ceiling (160 characters; 90 for Han, kana and
 * Hangul). If that is shorter than the window's lower bound (120; 50), sentences from the `fallback`
 * texts that add new information are appended (whole, least-repeated first) while they fit. If `primary`
 * opens with a single sentence longer than the ceiling, the purpose-written `fallback` sentences that
 * fit are tried before the text is cut at the last word/clause break with an ellipsis, as before.
 */
export function metaDescription(primary: string, fallback: string | readonly string[] = ""): string {
  const own = squash(primary);
  const win = metaWindow(own);
  if (own.length >= win.min && own.length <= win.max) return own;

  const pool = [...(typeof fallback === "string" ? [fallback] : fallback), SEARCH_ONLY_FALLBACK[own] ?? ""].flatMap(sentences);
  const ownSentences = sentences(own);
  const chosen: string[] = [];
  for (const sentence of ownSentences) {
    if (join([...chosen, sentence]).length > win.max) break;
    chosen.push(sentence);
  }
  const leftover = chosen.length < ownSentences.length;

  // The opening sentence is itself too long for the window: prefer a short, purpose-written summary
  // (the product's `short`/`tagline`) over cutting mid-sentence.
  if (chosen.length === 0) {
    // The first fitting one (callers pass the product `short` summary first); the loop below tops it up.
    const opening = pool.find((sentence) => sentence.length <= win.max);
    if (!opening) return ellipsisCut(own, win);
    chosen.push(opening);
  }

  while (join(chosen).length < win.min) {
    const seen = trigrams(join(chosen));
    let best: { sentence: string; share: number } | undefined;
    for (const sentence of pool) {
      if (chosen.includes(sentence) || join([...chosen, sentence]).length > win.max) continue;
      const share = redundancy(sentence, seen);
      if (share <= REDUNDANT_SHARE && (!best || share < best.share)) best = { sentence, share };
    }
    if (!best) break;
    chosen.push(best.sentence);
  }

  const text = join(chosen);
  if (text.length >= win.floor) return text;

  // Whole sentences are too short and `primary` has more text that did not fit as a sentence (a short
  // sentence followed by a long one): the word-break cut, with an ellipsis.
  if (leftover) return ellipsisCut(own, win);
  // All of `primary` is already in, and nothing new is left to add: a short snippet beats a repeated one.
  return text;
}
