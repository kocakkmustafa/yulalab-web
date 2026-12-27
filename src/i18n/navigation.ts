import { useLocale } from "next-intl";
import { createNavigation } from "next-intl/navigation";
import { useMemo } from "react";
import { routing } from "./routing";

const navigation = createNavigation(routing);
export const { Link, redirect, usePathname, getPathname } = navigation;

type Router = ReturnType<typeof navigation.useRouter>;

/** The saved choice, written as next-intl's own router writes it on a change of language. */
function saveLanguage(locale: string): void {
  const { maxAge, secure } = routing.localeCookie as { maxAge?: number; secure?: boolean };
  document.cookie = `NEXT_LOCALE=${locale}; Path=/; SameSite=Lax${maxAge === undefined ? "" : `; Max-Age=${maxAge}`}${secure ? "; Secure" : ""}`;
}

/**
 * THE RULE: one document, one language. Next's router learns from `/tr/…` that an address starts with the language, and in
 * the same document it would take the first word of an English address, which has none in front, for a language too. So
 * another language is opened by the browser, not by the router. The same holds for links: tests/one-language-per-page.test.ts.
 */
export function useRouter(): Router {
  const router = navigation.useRouter();
  const current = useLocale();
  return useMemo(() => {
    const opens = (how: "push" | "replace"): Router["push"] => (href, options) => {
      const locale = options?.locale;
      if (!locale || locale === current) return router[how](href, options);
      saveLanguage(locale);
      // Without the #name: with it "/#name" would become "/de/#name", which leads on to a second address.
      const [path, name] = typeof href === "string" ? href.split(/(?=#)/) : [href];
      window.location[how === "push" ? "assign" : "replace"](getPathname({ href: path || "/", locale }) + (name ?? ""));
    };
    return {
      ...router,
      push: opens("push"),
      replace: opens("replace"),
      // Nothing of another language is fetched into this document.
      prefetch: (href, options) => { if (!options?.locale || options.locale === current) router.prefetch(href, options); },
    };
  }, [current, router]);
}
