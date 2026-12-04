import { productShowcase, type ShowcaseQuestion } from "@/data/product-showcase";

/**
 * WEB-038: the product questions shown on /support come from the product pages' own FAQ
 * (src/data/product-showcase.ts, already published in fourteen languages), never from new copy written here.
 * An explicit allowlist by the English question text keeps it to at most five per product and leaves out
 * anything tied to a release ("What is new in Braavolabs 1.2.0 on iPhone?" goes stale). The frozen Motion apps
 * are covered by the general Motion question already on the page.
 *
 * If a listed question is renamed or removed in product-showcase.ts, this throws at build time instead of
 * silently dropping a question, so the list cannot drift.
 */
export const SUPPORT_PRODUCT_FAQ_MAX = 5;

export const SUPPORT_PRODUCT_FAQ = [
  {
    slug: "lifeos",
    name: "LifeOS",
    questions: [
      "Do I need an account?",
      "Does my health data leave my device?",
      "Which devices does it run on?",
      "How do I delete my account?",
    ],
  },
  {
    slug: "braavolabs",
    name: "Braavolabs",
    questions: [
      "Which AI models does it use?",
      "Which platforms is it on?",
      "What happens when a step fails?",
      "Which agents are in Company?",
      "Where is my data kept?",
    ],
  },
  {
    slug: "ostinato",
    name: "Ostinato",
    questions: ["Does it replace a teacher?", "Is my audio sent anywhere?", "When can I download it?"],
  },
] as const;

export type SupportProductFaq = { slug: string; name: string; items: ShowcaseQuestion[] };

export function supportProductFaq(): SupportProductFaq[] {
  return SUPPORT_PRODUCT_FAQ.map((entry) => {
    const all = productShowcase[entry.slug]?.faq ?? [];
    const items = entry.questions.map((question) => {
      const found = all.find((item) => item.question.en === question);
      if (!found) throw new Error(`support FAQ: "${question}" is not in the ${entry.slug} showcase FAQ`);
      return found;
    });
    if (items.length > SUPPORT_PRODUCT_FAQ_MAX) throw new Error(`support FAQ: more than ${SUPPORT_PRODUCT_FAQ_MAX} for ${entry.slug}`);
    return { slug: entry.slug, name: entry.name, items };
  });
}
