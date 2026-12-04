/**
 * Copy keys and text type of the Ostinato rhythm demo. Kept in its own module
 * with no imports so OstinatoDemoArea (server side, loads the demo through
 * next/dynamic) and OstinatoRhythmDemo (client) do not import each other.
 */
export const OSTINATO_DEMO_TEXT_KEYS = [
  "kicker", "title", "intro", "note", "start", "tapButton", "tapHint", "countIn", "running",
  "perfect", "good", "miss", "early", "late", "last", "accuracy", "summary", "resultHeading",
  "announceDone", "restart", "micLabel", "micOn", "micNote",
] as const;
export type OstinatoDemoText = Record<(typeof OSTINATO_DEMO_TEXT_KEYS)[number], string>;
