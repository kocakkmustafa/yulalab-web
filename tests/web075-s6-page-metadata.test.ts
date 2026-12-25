import type { Metadata } from "next";
import { describe, expect, it, vi } from "vitest";

vi.mock("next-intl/server", () => ({
  setRequestLocale: vi.fn(),
  getTranslations: async ({ namespace }: { namespace: string }) => (key: string) => `${namespace}.${key}`,
}));

vi.mock("@/i18n/navigation", () => ({ Link: () => null, redirect: vi.fn(), usePathname: vi.fn(), useRouter: vi.fn(), getPathname: vi.fn() }));

import { generateMetadata as contact } from "@/app/[locale]/contact/page";
import { generateMetadata as deleteLifeos } from "@/app/[locale]/delete-account/lifeos/page";
import { generateMetadata as privacy } from "@/app/[locale]/privacy/page";
import { generateMetadata as privacyBraavolabs } from "@/app/[locale]/privacy/braavolabs/page";
import { generateMetadata as privacyBurunfarki } from "@/app/[locale]/privacy/burunfarki/page";
import { generateMetadata as privacyLifeos } from "@/app/[locale]/privacy/lifeos/page";
import { generateMetadata as privacyMotion } from "@/app/[locale]/privacy/motion/page";
import { generateMetadata as studio } from "@/app/[locale]/studio/page";
import { generateMetadata as support } from "@/app/[locale]/support/page";
import { generateMetadata as terms } from "@/app/[locale]/terms/page";

type Meta = (a: { params: Promise<{ locale: string }> }) => Promise<Metadata>;
const pages: Array<[string, Meta, string]> = [
  ["contact", contact as Meta, "/contact"],
  ["delete-account/lifeos", deleteLifeos as Meta, "/delete-account/lifeos"],
  ["privacy", privacy as Meta, "/privacy"],
  ["privacy/braavolabs", privacyBraavolabs as Meta, "/privacy/braavolabs"],
  ["privacy/burunfarki", privacyBurunfarki as Meta, "/privacy/burunfarki"],
  ["privacy/lifeos", privacyLifeos as Meta, "/privacy/lifeos"],
  ["privacy/motion", privacyMotion as Meta, "/privacy/motion"],
  ["studio", studio as Meta, "/studio"],
  ["support", support as Meta, "/support"],
  ["terms", terms as Meta, "/terms"],
];

describe("page metadata", () => {
  it.each(pages)("%s: title, description and locale-aware canonical", async (_name, meta, route) => {
    const tr = await meta({ params: Promise.resolve({ locale: "tr" }) });
    const de = await meta({ params: Promise.resolve({ locale: "de" }) });
    expect(String(tr.title).length).toBeGreaterThan(0);
    expect(String(tr.description).length).toBeGreaterThan(0);
    expect(tr.alternates?.canonical).toBe(`/tr${route}`);
    expect((await meta({ params: Promise.resolve({ locale: "en" }) })).alternates?.canonical).toBe(route);
    expect(de.alternates?.canonical).toBe(`/de${route}`);
    expect(Object.keys(de.alternates?.languages ?? {})).toContain("en");
  });
});
