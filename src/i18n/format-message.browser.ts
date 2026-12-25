/**
 * What fills the gaps of a text in the browser (YL-041). next.config.mjs puts it in place of the formatter of
 * next-intl, in the browser files only: that one brings a parser for the whole ICU syntax (9 KB compressed, on every
 * page), and the texts the browser gets use two things of it, `{name}` and one simple plural. The server keeps the
 * full formatter. tests/format-message-browser.test.ts runs every browser text of all languages through both and
 * fails when one needs more than this file can do; such a text belongs into a server component, or its syntax here.
 */
type Values = Record<string, unknown>;
/** The number and plural rules come from next-intl, which keeps one of each per language. */
type Context = {
  locale: string;
  formatters: {
    getNumberFormat(locale: string, options: { numberingSystem: "latn" }): { format(value: number): string };
    getPluralRules(locale: string): { select(value: number): string };
  };
};

const fail = (what: string): never => {
  throw new Error(what);
};

function valueOf(values: Values, name: string): string | number {
  if (!(name in values)) return fail(`no value for {${name}}`);
  const value = values[name];
  return typeof value === "string" || typeof value === "number" ? value : value ? fail(`{${name}} is not a text or a number`) : "";
}

/** Text from `from` on, up to the closing bracket of the part it stands in or the end. `count` is what `#` stands for. */
function read(text: string, from: number, values: Values, context: Context, count?: string): [string, number] {
  let out = "";
  let i = from;
  while (i < text.length) {
    const c = text[i];
    const next = text[i + 1];
    if (c === "'" && next === "'") {
      out += "'";
      i += 2;
    } else if (c === "'" && next && /[{}<>#]/.test(next)) {
      fail("quoted syntax");
    } else if (c === "<" && next && /[a-z/]/i.test(next)) {
      fail("tag");
    } else if (c === "#" && count !== undefined) {
      out += count;
      i += 1;
    } else if (c === "}") {
      if (from === 0) fail("bracket without a start");
      return [out, i + 1];
    } else if (c === "{") {
      const head = /^\{\s*([\w-]+)\s*([,}])/.exec(text.slice(i)) ?? fail("argument");
      i += head[0].length;
      if (head[2] === "}") {
        out += valueOf(values, head[1]);
      } else {
        const [chosen, end] = plural(text, i, values, context, Number(valueOf(values, head[1])));
        out += chosen;
        i = end;
      }
    } else {
      out += c;
      i += 1;
    }
  }
  if (from !== 0) fail("bracket without an end");
  return [out, i];
}

/** `plural, one {…} other {…}}`; the rule of the language decides, an exact `=1` comes first. */
function plural(text: string, from: number, values: Values, context: Context, value: number): [string, number] {
  const start = /^\s*plural\s*,\s*/.exec(text.slice(from)) ?? fail("only plural");
  const forms: Record<string, string> = {};
  // Latin digits by name, as the server writes them (YL-088, src/lib/locale-format.ts).
  const count = context.formatters.getNumberFormat(context.locale, { numberingSystem: "latn" }).format(value);
  let i = from + start[0].length;
  for (;;) {
    const form = /^\s*(?:(=\d+|[a-z]+)\s*\{|\})/.exec(text.slice(i)) ?? fail("plural form");
    i += form[0].length;
    if (!form[1]) break;
    [forms[form[1]], i] = read(text, i, values, context, count);
  }
  return [forms[`=${value}`] ?? forms[context.formatters.getPluralRules(context.locale).select(value)] ?? forms.other ?? fail("no form"), i];
}

export default function formatMessage(_key: string, message: unknown, values: Values | undefined, context: Context): string {
  if (typeof message !== "string") return fail("not a text");
  if (!values && !/'[{}]/.test(message)) return message;
  return read(message, 0, values ?? {}, context)[0];
}
formatMessage.raw = true;
