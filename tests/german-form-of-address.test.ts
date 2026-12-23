import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { PRESS_TEXTS } from "@/data/press-texts";
import { PROCESS_MAILS } from "@/server/process-mails";

/**
 * YL-100: German on the site says "Sie" everywhere. This turns red when a "du" form comes back in the message files,
 * in a German text of a source file (everything under a `de` key or `const de` in src/**), in the press page or in a mail.
 */
type Text = readonly [place: string, text: string];

/** The whole text to the exact words in it that may stay. An entry that is no longer needed is red too. None is needed today. */
const EXCEPTIONS: Readonly<Record<string, readonly string[]>> = {};

const PRONOUN = "du|dich|dir|dein(?:e[mnrs]?|erseits|etwegen)?|euch|euer|eur(?:e[mnrs]?)";
const VERB =
  "bist|hast|kannst|willst|musst|darfst|sollst|solltest|möchtest|könntest|wirst|würdest|weißt|siehst|findest|brauchst|" +
  "ihr (?:seid|habt|könnt|wollt|müsst|dürft|sollt|möchtet|werdet|findet|braucht)";
/**
 * Commands to one person. Words that are also nouns ("Frage", "Folge", "Klick", "Versuche") count only with a word that
 * makes them a command. Commands to several people ("Wählt ...") look like "he chooses" and are known only before "uns".
 */
const COMMAND = [
  "schreibe?|wähle?|öffne|schließe|tippe|tipp (?:mit|auf)|klicke|klick (?:auf|hier|mit)|prüfe?|sende|schicke?|gib|lies|sieh|nutze|verwende|starte|lade",
  "melde|bereite|fasse|behebe|probiere?|entdecke?|lerne?|beschreibe?|geh|gehe|komm|komme|mach|mache|bleib|bleibe|lass|höre?|schaue?",
  "drücke?|bestätige|aktiviere|lösche|kündige|richte|setze?|beginne|erstelle|kontaktiere|ändere|sag|halte|zeige?|erfahre|kopiere|ziehe",
  "teste|trage|vergiss|nimm|hilf|sprich|fordere|installiere|speichere|füge|bewahre|überprüfe|antworte|klatsche?|schalte|übe",
  "registriere|führe|lege|genehmige|lehne|nenne|aktualisiere|deinstalliere|wiederhole|beantrage|stimme (?:zu|ab|deine)",
  "spiele? (?:mit|die|den|das|eine?n?|zu)|versuche? (?:es|noch|erneut|eine?n?)|vergleiche (?:die|den|das|antworten)",
  "besuche? (?:uns|unsere?n?|die|das)|frage? uns|folge? uns|stelle? sicher",
  "(?<=^|(?:und|oder|bitte|dann) |[.!?:;„] ?)(?:frage?|folge?|stelle?) (?:das|die|den|dem|der|eine?n?|nach)",
  "(?:schreibt|fragt|folgt|schickt|besucht|kontaktiert) uns",
].join("|");
const find = (words: string, text: string) => [...text.matchAll(new RegExp(`(?<!\\p{L})(?:${words})(?![\\p{L}-])`, "giu"))];
/** "Wie kündige ich ..." and "Ich nutze ..." are no commands: a command does not share its sentence with "ich"; the tab „Ich“ of LifeOS does not count. */
const duForms = (text: string): string[] => [
  ...find(`${PRONOUN}|${VERB}`, text).map(([word]) => word),
  ...text.split(/(?<=[.!?;:])\s/).filter((part) => find("(?<!„)ich", part).length === 0).flatMap((part) => find(COMMAND, part).map(([word]) => word)),
];

function strings(value: unknown, place: string): Text[] {
  if (typeof value === "string") return [[place, value]];
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, child]) => strings(child, place ? `${place}.${key}` : key));
}

/** Every string below a `de` key or in a `const de`, read from the source itself, so that a new file is seen without a new line here. */
function belowDe(file: string, source: string): Text[] {
  const tree = ts.createSourceFile(file, file.endsWith(".json") ? `(${source})` : source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: Text[] = [];
  const visit = (node: ts.Node, german: boolean): void => {
    if ((ts.isPropertyAssignment(node) || ts.isVariableDeclaration(node)) && node.initializer) {
      visit(node.initializer, german || node.name.getText(tree).replace(/["']/g, "") === "de");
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
        .filter((word) => !EXCEPTIONS[text]?.includes(word))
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
        "src/data/press-texts.ts",
        "src/data/privacy-copy.ts",
        "src/data/privacy-notice-text.json",
        "src/data/verification-copy.ts",
        "src/server/process-mails.ts",
      ]),
    );
  });

  it("every exception is still needed", () => {
    const all = new Set(Object.values(SOURCES).flatMap((texts) => texts().map(([, text]) => text)));
    for (const [text, words] of Object.entries(EXCEPTIONS)) {
      expect(all.has(text), text).toBe(true);
      expect(duForms(text), text).toEqual(expect.arrayContaining([...words]));
    }
  });

  it("knows the du forms and lets the Sie forms pass", () => {
    for (const text of [
      "Produkte, die du nutzen kannst", "Schreib uns.", "Deine Daten bleiben auf deinem Gerät.", "Wähle eine Karte.",
      "Öffne den Link und bestätige ihn.", "Könnt ihr euch anmelden?", "„Bereite eine Woche Beiträge vor.“", "Was ihr könnt: ihr habt die Wahl.",
      "Besuche unsere Website.", "Frage uns per E-Mail.", "Stelle das Tempo ein.", "Genehmige den Schritt.", "Tipp mit.", "Schreibt uns.", "Übe jeden Tag.",
      "Öffne in LifeOS den Tab „Ich“ (Einstellungen).", "Öffnen Sie die App und stelle das Tempo ein.",
    ]) expect(duForms(text), text).not.toEqual([]);
    for (const text of [
      "Produkte, die Sie nutzen können", "Schreiben Sie uns.", "Ihre Daten bleiben auf Ihrem Gerät.", "Frage", "Die App und ihr Umfang",
      "Bitte wählen Sie einen Zeitpunkt.", "Eine Woche Beiträge für unseren Launch vorbereiten.", "Suche", "Individuum",
      "Zu viele Versuche. Versuchen Sie es später erneut.", "drei Vergleiche", "Leertaste, Klick oder Touch", "Wie kündige ich mein Abonnement?",
      "Wenn ich mein Konto lösche, was passiert?", "Ich habe den Hinweis gelesen und bestätige das.", "Bitte uns per E-Mail schreiben.", "Öffnet einen E-Mail-Entwurf",
      "Das ist keine Folge der Löschung.", "Die Frage nach Ihrem Geburtsjahr erscheint einmal.", "An dieser Stelle die Datei ablegen.",
    ]) expect(duForms(text), text).toEqual([]);
  });
});
