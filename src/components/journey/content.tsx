import type { ReactElement } from "react";

/**
 * YL-105 (W5): notes, legal and accessibility pages in the new look, only in a build with NEXT_PUBLIC_JOURNEY_PAGES=1.
 * With the switch off the page comes back as it was; LinkedHeading does the same for headings. The words are never
 * touched (tests/journey-content.test.tsx compares them). No styles are imported here: they come with ContentFrame.
 */
export async function contentPage(page: ReactElement): Promise<ReactElement> {
  if (process.env.NEXT_PUBLIC_JOURNEY_PAGES === "1") {
    const { ContentFrame } = await import("./ContentFrame");
    return <ContentFrame>{page}</ContentFrame>;
  }
  return page;
}
