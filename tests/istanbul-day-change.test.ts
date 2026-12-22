import { afterEach, describe, expect, it, vi } from "vitest";
import { buildFeed, FEED_LOCALES } from "@/app/rss/feed";
import sitemap from "@/app/sitemap";
import { GET as version } from "@/app/version.json/route";
import { publicRegistry } from "@/data/public-registry";
import { presentClaims, presentSurfaces } from "@/lib/proof";
import { buildRegistryExport, checkRegistryExport, isExpired, siteDate, visibleDeleteAccountUrl } from "@/lib/public-registry";
import { judgeDay } from "../scripts/cloudflare-boundary.mjs";

// YL-038: the day changes in Istanbul at 21:00 UTC, while UTC, and so a Cloudflare or GitHub machine, still has the day
// before. Everything that depends on the day is asked one millisecond before and at that moment, on machines in three
// zones. Every instant is given here; the clock of the machine is never read. The rendered pages: claim-expiry-gate.
const ZONES = ["UTC", "Europe/Istanbul", "America/Los_Angeles", "Pacific/Kiritimati"];
/** The last millisecond of a day in Istanbul and the first of the next. */
const midnightAfter = (day: string): [Date, Date] => {
  const next = Date.parse(`${day}T21:00:00.000Z`);
  return [new Date(next - 1), new Date(next)];
};
const machineZone = process.env.TZ;
vi.setConfig({ testTimeout: 30_000 });
const setClock = (now: Date) => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(now); };

afterEach(() => {
  vi.useRealTimers();
  if (machineZone === undefined) delete process.env.TZ; else process.env.TZ = machineZone;
});

describe.each(ZONES)("midnight in Istanbul on a machine in %s", (zone) => {
  const enter = () => {
    process.env.TZ = zone;
    expect(new Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(zone); // the zone really changed
  };

  it.each([["2026-12-31", "2027-01-01"], ["2027-02-28", "2027-03-01"], ["2028-02-28", "2028-02-29"]])("%s becomes %s while UTC still has the old day", (day, next) => {
    enter();
    const [before, after] = midnightAfter(day);
    expect([siteDate(before), siteDate(after)]).toEqual([day, next]);
    expect(after.toISOString().slice(0, 10)).toBe(day);
    // Three hours later UTC changes its day too; in Istanbul nothing happens then.
    expect(siteDate(new Date(Date.parse(`${next}T00:00:00Z`)))).toBe(next);
    expect([isExpired(day, before), isExpired(day, after)]).toEqual([false, true]);
  });

  it("every expiry of the registry ends at that moment: claims, store places, deletion address, export", () => {
    enter();
    let checked = 0;
    for (const record of publicRegistry) {
      const open = (now: Date) => {
        const exported = buildRegistryExport([record], now, []);
        return {
          asOf: exported.asOf,
          claims: presentClaims(record, now).map((c) => c.kind),
          told: exported.products[0].claims.map((c) => c.statementTr !== ""),
          places: presentSurfaces(record, now).map((s) => s.statusConfirmed),
          deletion: visibleDeleteAccountUrl(record, now),
        };
      };
      const days = new Set([...record.claims.map((c) => c.expiresAt), ...record.surfaces.map((s) => s.expiresAt), record.deleteAccountExpiresAt].filter((d): d is string => Boolean(d)));
      for (const day of days) {
        const [before, after] = midnightAfter(day).map(open);
        expect(before.asOf).toBe(day);
        expect(after.asOf > day).toBe(true);
        record.claims.forEach((c, i) => {
          if (c.expiresAt !== day) return;
          checked += 1;
          expect(before.claims[i], c.id).not.toBe("lapsed");
          expect(after.claims[i], c.id).toBe("lapsed");
          expect([before.told[i], after.told[i]], c.id).toEqual([true, false]);
        });
        record.surfaces.forEach((s, i) => {
          if (s.expiresAt !== day) return;
          checked += 1;
          expect([before.places[i], after.places[i]], `${record.slug} ${s.kind}`).toEqual([true, false]);
        });
        if (record.deleteAccountExpiresAt === day && !record.deleteAccountUrl?.startsWith("/")) {
          checked += 1;
          expect([before.deletion, after.deletion], record.slug).toEqual([record.deleteAccountUrl, undefined]);
        }
      }
    }
    expect(checked).toBeGreaterThan(5);
  });

  it("an export made on the last day is refused from midnight on, and a new one is accepted", () => {
    enter();
    const day = publicRegistry.flatMap((r) => r.claims).map((c) => c.expiresAt).filter(Boolean).sort()[0]!;
    const [before, after] = midnightAfter(day);
    const made = (now: Date) => `${JSON.stringify(buildRegistryExport(publicRegistry, now), null, 2)}\n`;
    expect(checkRegistryExport(made(before), publicRegistry, before)).toEqual({ errors: [], warnings: [] });
    expect(checkRegistryExport(made(before), publicRegistry, after).errors.length).toBeGreaterThan(0);
    expect(checkRegistryExport(made(after), publicRegistry, after)).toEqual({ errors: [], warnings: [] });
    // One made after midnight is no file "of tomorrow" for a machine whose own day is still the old one.
    expect(judgeDay("/portfolio-registry.json", made(after), after)).toEqual([]);
    expect(judgeDay("/portfolio-registry.json", made(after), before).map(([rule]: string[]) => rule)).toContain("day-registry");
    expect(judgeDay("/portfolio-registry.json", made(before), before)).toEqual([]);
    expect(judgeDay("/portfolio-registry.json", made(before), after).map(([rule]: string[]) => rule)).toContain("day-expired");
  });

  it("sitemap and feeds carry the dates of the content, not the day of the build", async () => {
    enter();
    const made = [];
    for (const now of midnightAfter("2026-12-31")) {
      setClock(now);
      made.push(JSON.stringify([sitemap(), await Promise.all(FEED_LOCALES.map(buildFeed))]));
    }
    expect(made[0]).toBe(made[1]);
  });

  it("the version file names the moment of the build, the same in every zone", async () => {
    enter();
    const [, after] = midnightAfter("2026-12-31");
    setClock(after);
    const text = await version().text();
    expect(JSON.parse(text).builtAt).toBe("2026-12-31T21:00:00.000Z");
    expect(judgeDay("/version.json", text, after)).toEqual([]);
    expect(judgeDay("/version.json", text, new Date(after.getTime() - 1)).map(([rule]: string[]) => rule)).toEqual(["day-build"]);
  });
});

describe("the day rules of the boundary command", () => {
  const [before, after] = midnightAfter("2026-12-31");
  const entry = (day: string) => sitemap().map((e) => `<url><loc>${e.url}</loc><lastmod>${day}</lastmod></url>`).join("");

  it("a page changed on the new day is right from midnight on in Istanbul, not three hours later", () => {
    expect(judgeDay("/sitemap.xml", entry("2027-01-01"), after)).toEqual([]);
    expect(judgeDay("/sitemap.xml", entry("2027-01-01"), before)).toEqual([["day-sitemap", "lastmod 2027-01-01"]]);
  });

  it("an ended deletion address asks for a new build once, and is quiet after it", () => {
    const day = publicRegistry.find((r) => r.deleteAccountExpiresAt && !r.deleteAccountUrl?.startsWith("/"))!.deleteAccountExpiresAt!;
    const [last, next] = midnightAfter(day);
    const told = (made: Date, now: Date) => judgeDay("/portfolio-registry.json", JSON.stringify(buildRegistryExport(publicRegistry, made)), now).filter(([, text]: string[]) => text.includes("deletion")).length;
    expect([told(last, last), told(last, next), told(next, next)]).toEqual([0, 1, 0]);
  });

  it("a feed date is at noon UTC, which is the same day in Istanbul", () => {
    const feed = (date: string) => `<item><pubDate>${date}</pubDate>`;
    expect(judgeDay("/rss.xml", feed("Thu, 31 Dec 2026 12:00:00 GMT"), before)).toEqual([]);
    expect(judgeDay("/rss.xml", feed("Thu, 31 Dec 2026 21:00:00 GMT"), after)).toHaveLength(1);
    expect(judgeDay("/rss.xml", feed("Fri, 01 Jan 2027 12:00:00 GMT"), before)).toHaveLength(1);
  });
});
