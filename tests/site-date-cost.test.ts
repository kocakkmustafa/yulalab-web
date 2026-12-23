import { afterEach, describe, expect, it, vi } from "vitest";
import { siteDate } from "@/lib/public-registry";

// YL-041: the home page asks for the date while React takes over the page. The first date formatter with a time zone
// makes the browser load its calendar and zone data; on a slowed-down phone that is tens of milliseconds inside the
// first tap. Istanbul has had one offset since 2016, so the date needs no formatter.
const HOUR = 3_600_000;
const byCalendar = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Istanbul", year: "numeric", month: "2-digit", day: "2-digit" });

afterEach(() => vi.restoreAllMocks());

describe("the site's date", () => {
  it("is found without a date formatter", () => {
    const made = vi.spyOn(Intl, "DateTimeFormat");
    expect(siteDate(new Date("2026-12-23T20:59:59.999Z"))).toBe("2026-12-23");
    expect(siteDate(new Date("2026-12-23T21:00:00.000Z"))).toBe("2026-12-24");
    expect(made).not.toHaveBeenCalled();
  });

  // Turns red with the first zone data in which Istanbul changes its clock again: then siteDate has to follow.
  it("agrees with the time zone data around every midnight from 2015 to 2045", () => {
    const wrong: string[] = [];
    for (let day = Date.UTC(2015, 0, 1); day < Date.UTC(2045, 0, 1); day += 24 * HOUR) {
      for (const at of [day - 3 * HOUR - 1, day - 3 * HOUR, day - 2 * HOUR - 1, day - 2 * HOUR, day + 12 * HOUR]) {
        const now = new Date(at);
        if (siteDate(now) !== byCalendar.format(now)) wrong.push(now.toISOString());
      }
    }
    expect(wrong).toEqual([]);
  }, 30_000);

  it("still refuses a date that is none", () => {
    expect(() => siteDate(new Date(Number.NaN))).toThrow(RangeError);
  });
});
