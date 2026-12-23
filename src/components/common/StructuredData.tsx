"use client";

import { use, useState } from "react";

/**
 * The structured data of the site, in the HTML once (YL-041).
 *
 * `JsonLd` as a server component stands in every page twice: as the script that
 * search engines read, and again in the data React keeps for the page. Here the
 * graph is built while the HTML is written and nowhere else: the browser build
 * drops the import, and hydration takes the text over from the script that is
 * already there. The graph is the same in all languages, so a layout mounted
 * anew by a change of language takes it over as well.
 */
const SCRIPT_ID = "structured-data";

const onServer = typeof window === "undefined" ? import("./JsonLd") : null;

export function StructuredData() {
  const graph = onServer ? use(onServer).structuredDataText() : null;
  const [json] = useState(() => graph ?? document.getElementById(SCRIPT_ID)?.textContent ?? "");
  return (
    <script
      id={SCRIPT_ID}
      type="application/ld+json"
      // Static data derived from local config, with `<`, `>`, `&` escaped (serializeJsonLd).
      dangerouslySetInnerHTML={{ __html: json }}
    />
  );
}
