// What src/app/[locale]/page.tsx leaves out of the data for the 3D opening: nothing the opening reads may be missing.
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const DIR = "src/components/experience";
const files = readdirSync(DIR).filter((f) => /\.tsx?$/.test(f) && f !== "types.ts");
const opening = files.map((f) => readFileSync(`${DIR}/${f}`, "utf8")).join("\n");
const page = readFileSync("src/app/[locale]/page.tsx", "utf8");
const reads = (field: string) => new RegExp(`\\b${field}\\b`).test(opening);
/** The names in an Omit of the page's own types. */
const left = (after: string) => [...page.slice(page.indexOf(after) + after.length).split(";")[0].matchAll(/"(\w+)"/g)].map((m) => m[1]);

describe("fields the home page does not send to the opening", () => {
  it("are read by no file of it", () => {
    const portfolio = left('portfolio: Omit<ExperienceCopy["portfolio"],');
    expect(portfolio).toEqual(["liveAction", "researchAction", "productCounter"]);
    expect(left("type SentProduct = Omit<ExperienceProduct,")).toEqual(["updatedAt"]);
    expect([...portfolio, "updatedAt"].filter(reads)).toEqual([]);
    expect(reads("allProjects"), "the search finds a field that is read").toBe(true);
  });

  it("or belong to development pictures, and the page sends no picture", () => {
    const ui = left("type UnreadUi =");
    // By name: `closeImage` and `developmentView` belong to a dialog that is always there, so they must be sent.
    expect([...ui].sort()).toEqual(["completeScreen", "datedBuild", "developmentPreview", "enlargeScreen", "firstStartDevelopmentView", "firstStartPreview", "inAppDevelopmentView"]);
    // Read only beside a picture; a page that sends one again has to send these words too.
    expect(ui.filter((field) => !reads(field))).toEqual([]);
    expect(page.match(/\bscreenshots:.*/g)).toEqual(["screenshots: [],"]);
    expect(page.match(/\bdevelopmentPreviews:.*/g)).toEqual(["developmentPreviews: [],"]);
  });
});
