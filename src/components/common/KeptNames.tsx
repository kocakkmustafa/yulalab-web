import { Fragment } from "react";

/**
 * Product names keep their own letters in small capitals (YL-090). The browser follows the language of the page:
 * in Turkish `uppercase` turns "LifeOS" into "LİFEOS". The name is marked as English, the words around it are not.
 */
const NAMES = /(LifeOS|Braavolabs|Motion|Choreia|Lissom|Gravita|JabLab|Ostinato|Yula Lab)/;
const NAMES_ONLY = new RegExp(`^${NAMES.source}( · ${NAMES.source})*$`);

/** Only a name with a space or an end on both sides: a tag inside "Motion-Datenschutz" would count as a new word (tests/legal-text). */
const NAMES_ALONE = new RegExp(`(?<!\\S)${NAMES.source}(?!\\S)`);

/** "en" for a label that is nothing but names, for labels that must stay one piece of text. */
export const nameLang = (label: string) => (NAMES_ONLY.test(label) ? "en" : undefined);

export function KeptNames({ children }: { children: string }) {
  return children.split(NAMES_ALONE).map((part, i) =>
    i % 2 ? <span key={i} lang="en">{part}</span> : <Fragment key={i}>{part}</Fragment>);
}

/** For lines whose other languages keep one piece of text: only Turkish capitals change the letters. */
export function TurkishKeptNames({ locale, children }: { locale?: string; children: string }) {
  return locale === "tr" ? <KeptNames>{children}</KeptNames> : children;
}
