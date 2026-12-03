import { afterEach, describe, expect, it } from "vitest";
import robots from "@/app/robots";
import sitemap from "@/app/sitemap";

// WEB-074 (DNT-ARY-13): robots.txt keeps crawlers out of /api/. The prototype
// routes are deliberately NOT disallowed: they carry a noindex meta tag, which
// a crawler can only see if it is allowed to fetch the page.
const saved = process.env.NEXT_PUBLIC_SITE_URL;

afterEach(() => {
  if (saved === undefined) delete process.env.NEXT_PUBLIC_SITE_URL;
  else process.env.NEXT_PUBLIC_SITE_URL = saved;
});

describe("robots.txt", () => {
  it("allows the site and disallows only /api/", () => {
    delete process.env.NEXT_PUBLIC_SITE_URL;
    expect(robots().rules).toEqual([{ userAgent: "*", allow: "/", disallow: "/api/" }]);
  });

  it("does not disallow the prototype routes (their noindex must stay reachable)", () => {
    const text = JSON.stringify(robots().rules);
    expect(text).not.toContain("prototype");
  });

  it("advertises the sitemap and host on the canonical origin", () => {
    delete process.env.NEXT_PUBLIC_SITE_URL;
    const result = robots();
    expect(result.sitemap).toBe("https://yulalab.com/sitemap.xml");
    expect(result.host).toBe("https://yulalab.com");
  });

  it("follows NEXT_PUBLIC_SITE_URL without a trailing slash, in lockstep with the sitemap", () => {
    process.env.NEXT_PUBLIC_SITE_URL = "https://staging.example.test/";
    const result = robots();
    expect(result.sitemap).toBe("https://staging.example.test/sitemap.xml");
    expect(result.host).toBe("https://staging.example.test");
    const urls = sitemap().map((entry) => entry.url);
    expect(urls.length).toBeGreaterThan(0);
    expect(urls.every((url) => url.startsWith("https://staging.example.test"))).toBe(true);
  });
});
