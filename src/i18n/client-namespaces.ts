/**
 * Message paths the root layout hands to the browser on every page: header and the skip button of the 3D opening,
 * whose other texts come as data from the home page (YL-041).
 * They are part of every page's HTML, so a text only one section uses belongs into SEGMENT_MESSAGE_PATHS, and a text only
 * the server reads (the footer's, the words of the door cards) stands in no list. One by one, not "header" whole:
 * tests/client-namespaces.test.ts compares this list with what the files read, in both directions.
 */
export const SHELL_MESSAGE_PATHS = [
  "experience.loaderSkip",
  "header.home", "header.manifesto", "header.transparency", "header.projects", "header.contact", "header.consulting",
  "header.ctaProjects", "header.menuOpen", "header.menuClose", "header.language", "header.languageHint",
  "header.skipToContent", "header.mainNavigation", "header.doors", "header.doorsPanel",
  "home.doors.products.title", "home.doors.work.title", "home.doors.partners.title", "home.doors.inspect.title",
] as const;

/**
 * Message paths of the client components inside one section (src/app/[locale]/<segment>/layout.tsx hands them out).
 * Inside a section they REPLACE the shell's, so a section lists everything its own client components read.
 */
export const SEGMENT_MESSAGE_PATHS = {
  consulting: ["altcha", "leadForm"],
  contact: ["altcha", "leadForm"],
  "delete-account": ["accountDeletion"],
  lab: ["braavolabsRunDemo", "labDemos", "lifeosDemo", "ostinatoDemo"],
  projects: ["projectsIndex", "status"],
  studio: ["altcha", "studio.form"],
} as const;
export type MessageSegment = keyof typeof SEGMENT_MESSAGE_PATHS;

/**
 * Every message path some client file reads (WEB-180-C). Every `useTranslations(...)` call reachable from a
 * `"use client"` file must be covered here; tests/client-namespaces.test.ts scans the source and fails when one is
 * missing, here or in the two lists above. A dotted entry ("home.doors") keeps only that subtree.
 */
export const CLIENT_MESSAGE_PATHS = [
  "accountDeletion",
  "altcha",
  "braavolabsRunDemo",
  "common",
  "experience",
  "header",
  "home.doors",
  "labDemos",
  "leadForm",
  "lifeosDemo",
  "ostinatoDemo",
  "projectsIndex",
  "status",
  "studio.form",
] as const;

type Tree = Record<string, unknown>;

const isTree = (value: unknown): value is Tree =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Returns a new object holding only `paths` of `messages` (missing paths are skipped). */
export function pickMessages(messages: Tree, paths: readonly string[] = CLIENT_MESSAGE_PATHS): Tree {
  const out: Tree = {};
  for (const path of paths) {
    const parts = path.split(".");
    let source: unknown = messages;
    for (const part of parts) {
      source = isTree(source) && Object.hasOwn(source, part) ? source[part] : undefined;
    }
    if (source === undefined) continue;
    let target = out;
    parts.slice(0, -1).forEach((part) => {
      target = (isTree(target[part]) ? target[part] : (target[part] = {})) as Tree;
    });
    target[parts[parts.length - 1]] = source;
  }
  return out;
}
