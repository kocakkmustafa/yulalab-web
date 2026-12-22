/**
 * YL-SEC-01. A redirect target built from the visitor's address must stay on our own origin.
 *
 * Checking the text is not enough: the URL parser drops tabs and line breaks and resolves dot segments
 * (also `%2e`), so "/<tab>/host" and "/.//host" both become "//host". Next then writes `Location` without
 * the origin, and a browser reads "//host" as another site. So the target is built first, and what is
 * checked is the text that will be sent.
 */

/** Control characters and backslashes, plain or percent-encoded once more. */
const UNSAFE = /[\p{Cc}\\]|%(?:[01][0-9a-f]|7f|5c|c2%[89][0-9a-f])/iu;

export function hasUnsafeCharacters(path: string): boolean {
  return UNSAFE.test(path);
}

/** The target on the origin of `requestUrl`, or null when it must be refused (answer 400). */
export function ownOriginTarget(
  requestUrl: string,
  pathname: string,
  search = new URL(requestUrl).search,
): URL | null {
  if (hasUnsafeCharacters(pathname)) return null;
  const target = new URL(requestUrl);
  target.pathname = pathname;
  if (target.search !== search) target.search = search;
  const sent = `${target.pathname}${target.search}`;
  if (!URL.canParse(sent, target.origin)) return null;
  const read = new URL(sent, target.origin);
  return read.origin === target.origin && read.pathname === target.pathname ? target : null;
}
