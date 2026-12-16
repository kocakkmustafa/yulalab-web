/**
 * Message paths the client bundle needs (WEB-180-C).
 *
 * The root layout hands NextIntlClientProvider only these paths of the
 * active locale's catalogue instead of the whole catalogue. Every
 * `useTranslations(...)` call reachable from a `"use client"` file must be
 * covered here; tests/client-namespaces.test.ts scans the source and fails
 * when one is missing. A dotted entry ("home.doors") keeps only that subtree.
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
