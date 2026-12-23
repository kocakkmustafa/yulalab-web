import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { PRESS_TEXTS } from "@/data/press-texts";
import { PROCESS_MAILS } from "@/server/process-mails";

/**
 * YL-100: German on the site says "Sie" everywhere. This turns red when a "du" form comes back in the message files,
 * in a German text of a source file (everything under a `de` key in src/**), in the press page or in a mail.
 */
type Text = readonly [place: string, text: string];

/** `place` to the exact words that may stay. An entry that is no longer needed is red too. */
const EXCEPTIONS: Readonly<Record<string, readonly string[]>> = {};

const PRONOUN = "du|dich|dir|dein(?:e[mnrs]?|erseits|etwegen)?|euch|euer|eur(?:e[mnrs]?)";
const VERB =
  "bist|hast|kannst|willst|musst|darfst|sollst|solltest|möchtest|könntest|wirst|würdest|weißt|siehst|findest|brauchst|" +
  "ihr (?:seid|habt|könnt|wollt|müsst|dürft|sollt|möchtet|werdet|findet|braucht)";
// Commands to one person. Words that are also nouns ("Frage", "Suche", "Folge", "Stelle", "Besuche") are left out on purpose,
// "Klick", "Versuche" and "Vergleiche" count only with a word that makes them a command. "Wie kündige ich ..." is no command.
const COMMAND =
  "schreibe?|wähle?|öffne|schließe|tippe|klicke|klick (?:auf|hier)|prüfe?|sende|gib|lies|sieh|nutze|verwende|starte|lade|melde|bereite|fasse|behebe|" +
  "probiere?|entdecke?|lerne?|versuche? (?:es|noch|erneut)|beschreibe?|stell|geh|gehe|komm|komme|mach|mache|frag|bleib|bleibe|lass|höre?|schau|schaue|" +
  "drücke?|bestätige|aktiviere|lösche|kündige|richte|setze?|beginne|erstelle|kontaktiere|vergleiche (?:die|den|das|deine)|ändere|sag|halte|zeig|zeige|" +
  "erfahre|folg|kopiere|ziehe|teste|trage|vergiss|nimm|hilf|sprich|fordere|installiere|speichere|füge|bewahre|überprüfe|antworte|klatsche|" +
  "schalte|bitte uns";
const DU = new RegExp(`(?<!\\p{L})(?:${PRONOUN}|${VERB}|${COMMAND})(?![\\p{L}-])(?! ich(?!\\p{L}))`, "giu");
const duForms = (text: string): string[] => [...text.matchAll(DU)].map(([word]) => word);

function strings(value: unknown, place: string): Text[] {
  if (typeof value === "string") return [[place, value]];
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, child]) => strings(child, place ? `${place}.${key}` : key));
}

/** Every string below a `de` key, read from the source itself, so that a new file is seen without a new line here. */
function belowDe(file: string, source: string): Text[] {
  const tree = ts.createSourceFile(file, file.endsWith(".json") ? `(${source})` : source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: Text[] = [];
  const visit = (node: ts.Node, german: boolean): void => {
    if (ts.isPropertyAssignment(node)) {
      const inside = german || node.name.getText(tree).replace(/["']/g, "") === "de";
      visit(node.initializer, inside);
      return;
    }
    const text = ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node) ? node.text : null;
    if (german && text !== null) found.push([`${file}:${tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1}`, text]);
    ts.forEachChild(node, (child) => visit(child, german));
  };
  visit(tree, false);
  return found;
}

const json = (file: string): unknown => JSON.parse(readFileSync(file, "utf8"));
const sourceFiles = readdirSync("src", { recursive: true, encoding: "utf8", withFileTypes: true })
  .filter((entry) => entry.isFile() && /\.(?:tsx?|json)$/.test(entry.name))
  .map((entry) => path.join(entry.parentPath, entry.name).split(path.sep).join("/"));

const SOURCES: Readonly<Record<string, () => Text[]>> = {
  messages: () => strings(json("messages/de.json"), ""),
  content: () => strings(json("messages/content-de.json"), ""),
  "source files": () => sourceFiles.flatMap((file) => belowDe(file, readFileSync(file, "utf8"))),
  press: () => strings(PRESS_TEXTS.de, "press"),
  mails: () => Object.entries(PROCESS_MAILS).flatMap(([name, mail]) => strings(mail.texts.de, `mail.${name}`)),
};

describe("German says Sie", () => {
  it.each(Object.keys(SOURCES))("%s: no du form", (source) => {
    const texts = SOURCES[source]();
    // The reader must really see German: each source addresses the visitor with "Sie" or "Ihr" somewhere.
    expect(texts.some(([, text]) => /(?<!\p{L})(?:Sie|Ihre?[mnrs]?|Ihnen)(?!\p{L})/u.test(text))).toBe(true);
    const found = texts.flatMap(([place, text]) =>
      duForms(text)
        .filter((word) => !EXCEPTIONS[place]?.includes(word))
        .map((word) => `${place}: "${word}" in "${text.slice(0, 80)}"`),
    );
    expect(found).toEqual([]);
  });

  it("the source files that hold German visitor texts are all seen", () => {
    const files = new Set(SOURCES["source files"]().map(([place]) => place.replace(/:\d+$/, "")));
    expect([...files]).toEqual(
      expect.arrayContaining([
        "src/components/theme/theme-copy.ts",
        "src/data/legal-text.json",
        "src/data/measurement-choice-texts.ts",
        "src/data/motion-consent-copy.ts",
        "src/data/privacy-copy.ts",
        "src/data/privacy-notice-text.json",
        "src/data/verification-copy.ts",
        "src/server/process-mails.ts",
      ]),
    );
  });

  it("every exception is still needed", () => {
    const all = new Map(Object.values(SOURCES).flatMap((texts) => texts()));
    for (const [place, words] of Object.entries(EXCEPTIONS)) {
      expect(duForms(all.get(place) ?? ""), place).toEqual(expect.arrayContaining([...words]));
    }
  });

  it("knows the du forms and lets the Sie forms pass", () => {
    for (const text of [
      "Produkte, die du nutzen kannst", "Schreib uns.", "Deine Daten bleiben auf deinem Gerät.", "Wähle eine Karte.",
      "Öffne den Link und bestätige ihn.", "Könnt ihr euch anmelden?", "„Bereite eine Woche Beiträge vor.“", "Was ihr könnt: ihr habt die Wahl.",
    ]) expect(duForms(text), text).not.toEqual([]);
    for (const text of [
      "Produkte, die Sie nutzen können", "Schreiben Sie uns.", "Ihre Daten bleiben auf Ihrem Gerät.", "Frage", "Die App und ihr Umfang",
      "Bitte wählen Sie einen Zeitpunkt.", "Eine Woche Beiträge für unseren Launch vorbereiten.", "Suche", "Individuum",
      "Zu viele Versuche. Versuchen Sie es später erneut.", "drei Vergleiche", "Leertaste, Klick oder Touch", "Wie kündige ich mein Abonnement?",
    ]) expect(duForms(text), text).toEqual([]);
  });
});
