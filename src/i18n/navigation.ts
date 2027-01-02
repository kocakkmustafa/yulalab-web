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
 * THE RULE: one document, one language. What Next's router has learned about the addresses of a page it keeps for the next
 * ones, and English alone has no language in front of its addresses. So another language is opened by the browser, as a page
 * of its own, and not by the router. The same holds for links: tests/one-language-per-page.test.ts.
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
      const at = typeof href === "string" ? href.indexOf("#") : -1;
      const [path, name] = typeof href === "string" && at >= 0 ? [href.slice(0, at), href.slice(at)] : [href, ""];
      window.location[how === "push" ? "assign" : "replace"](getPathname({ href: path || "/", locale }) + name);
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
