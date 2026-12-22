/**
 * YL-079: the campaign tags (utm_*) that may be stored. A link from outside can carry anything in them, also the
 * number or name of a person, so a value that is not listed becomes "other": the visit counts, the value is not in the event.
 * The browser does this before it sends, the server again before it stores.
 *
 * Starting a campaign: add its tag here first. Never a value that is different for each recipient.
 */
export const UTM_FIELDS = ["source", "medium", "campaign", "content"] as const;
export type UtmField = (typeof UTM_FIELDS)[number];

export const KNOWN_TAGS: Readonly<Record<UtmField, readonly string[]>> = {
  source: ["links", "google", "instagram", "linkedin", "tiktok", "x", "youtube"],
  medium: ["email", "organic", "qr", "referral", "social"],
  campaign: [],
  content: [],
};

export const OTHER_TAG = "other";

export function storedTag(field: UtmField, value: string): string {
  return KNOWN_TAGS[field].includes(value) ? value : OTHER_TAG;
}
