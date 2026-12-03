/**
 * Copy keys and text type of the LifeOS decision demo. Kept in its own module
 * with no imports so LifeosDemoArea (server side, loads the demo through
 * next/dynamic) and LifeosDecisionDemo (client) do not import each other.
 */
export const LIFEOS_DEMO_TEXT_KEYS = [
  "kicker", "title", "intro", "note", "badge", "cardsLegend", "card1", "card2", "card3",
  "customLabel", "customHint", "whenLegend", "whenDay", "whenWeek", "preview", "setButton",
  "doneHeading", "doneBody", "announceDone", "restart",
] as const;
export type LifeosDemoText = Record<(typeof LIFEOS_DEMO_TEXT_KEYS)[number], string>;
