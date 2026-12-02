/**
 * Meta-description builder for the product pages (WEB-025). A search snippet
 * shows roughly 120–160 characters; the product taglines are under 50, which
 * left the snippet to the engine's guess. The text always comes from the
 * product's own localized description, so no claim is written twice: this
 * function only chooses where to stop.
 */
export const META_DESCRIPTION_MIN = 120;
export const META_DESCRIPTION_MAX = 160;

const CJK_SENTENCE_END = /[。！？]/;
const LATIN_SENTENCE_END = /[.!?]/;
const SOFT_BREAK = /[\s,;:、，；：]/;

const squash = (value: string) => value.replace(/\s+/g, " ").trim();

/**
 * `primary` is cut at the last full sentence that ends inside the window; if
 * no sentence ends there, at the last word/clause break with an ellipsis. A
 * `primary` that is too short (dense scripts such as zh-Hans) is extended with
 * the `fallback` texts, in order, until it reaches the window.
 */
export function metaDescription(primary: string, fallback: string | readonly string[] = ""): string {
  let text = squash(primary);
  for (const extra of typeof fallback === "string" ? [fallback] : fallback) {
    if (text.length >= META_DESCRIPTION_MIN) break;
    if (extra) text = squash(`${text} ${extra}`);
  }
  if (text.length <= META_DESCRIPTION_MAX) return text;

  let end = -1;
  for (let i = META_DESCRIPTION_MIN - 1; i < META_DESCRIPTION_MAX; i += 1) {
    const char = text[i];
    const closes =
      CJK_SENTENCE_END.test(char) ||
      (LATIN_SENTENCE_END.test(char) && (i + 1 === text.length || /\s/.test(text[i + 1])));
    if (closes) end = i + 1;
  }
  if (end > 0) return text.slice(0, end).trim();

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
