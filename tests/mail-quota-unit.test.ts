import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { activeMailQuota, MAIL_QUOTA_ENV as E, readMailQuota, resetMailQuotaLog } from "@/server/mail-quota";

// YL-062a. Every number here is made up; none is the provider's.
const ON = { [E.enabled]: "1", [E.timeZone]: "UTC", [E.otherProductsPercent]: "25" };

beforeEach(() => { resetMailQuotaLog(); });
afterEach(() => { vi.restoreAllMocks(); });

describe("readMailQuota", () => {
  it.each([undefined, "", "0"])("is off for %s, whatever else is set", (enabled) => {
    expect(readMailQuota({ [E.enabled]: enabled, [E.day]: "nonsense" })).toEqual({ state: "off" });
  });

  it("names a limit nobody knows `unknown`: not zero, not endless", () => {
    expect(readMailQuota({ [E.enabled]: "1" })).toEqual({ state: "unknown" });
    expect(readMailQuota({ ...ON, [E.day]: "unknown", [E.month]: "" })).toEqual({ state: "unknown" });
    expect(readMailQuota({ ...ON, [E.day]: "200" })).toEqual({
      state: "active", timeZone: "UTC", own: { hour: "unknown", day: 150, month: "unknown" }, recipientDay: "unknown", monthStart: null,
    });
  });

  it("reads the starting figure of a month", () => {
    expect(readMailQuota({ ...ON, [E.month]: "1000", [E.monthStart]: "2027-01:120" })).toMatchObject({
      state: "active", monthStart: { month: "2027-01", used: 120 },
    });
  });

  it("takes the other products' part off every account limit, rounded down", () => {
    expect(readMailQuota({ ...ON, [E.hour]: "11", [E.day]: "101", [E.month]: "1000", [E.recipientDay]: "6" })).toMatchObject({
      own: { hour: 8, day: 75, month: 750 }, recipientDay: 6,
    });
  });

  it.each([
    ["a switch that is not 1 or 0", { [E.enabled]: "true" }, [E.enabled]],
    ["zero", { [E.day]: "0" }, [E.day]],
    ["a negative number", { [E.month]: "-5" }, [E.month]],
    ["text", { [E.hour]: "many" }, [E.hour]],
    ["a fraction", { [E.day]: "10.5" }, [E.day]],
    ["Infinity", { [E.day]: "Infinity" }, [E.day]],
    ["a space", { [E.day]: " 100" }, [E.day]],
    ["fewer mails per address than requests are stored", { [E.recipientDay]: "4" }, [E.recipientDay]],
    ["more in a day than in a month", { [E.day]: "1001" }, [E.month, E.day]],
    ["a starting figure that is not one", { [E.monthStart]: "2027-13:5" }, [E.monthStart]],
    ["a starting figure without a month limit", { [E.month]: "", [E.monthStart]: "2027-01:5" }, [E.monthStart]],
    ["a misspelt name", { MAIL_QUOTA_MONTHLY: "100" }, ["MAIL_QUOTA_MONTHLY"]],
    ["nothing left for the website", { [E.day]: "100", [E.otherProductsPercent]: "96" }, [E.otherProductsPercent]],
    ["an own part that is too small", { [E.day]: "6" }, [E.day]],
    ["another time zone", { [E.timeZone]: "Mars/Olympus" }, [E.timeZone]],
    ["a limit without a time zone", { [E.day]: "100", [E.timeZone]: "" }, [E.timeZone]],
    ["a limit without the other products' part", { [E.day]: "100", [E.otherProductsPercent]: "" }, [E.otherProductsPercent]],
  ])("is broken as a whole for %s, naming the variable", (_case, env, faults) => {
    expect(readMailQuota({ ...ON, [E.month]: "1000", ...env })).toEqual({ state: "broken", faults });
  });

  it("logs a broken configuration by name only, once a minute, and applies nothing", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const env = { ...ON, [E.day]: "pasted-secret" };
    expect([activeMailQuota(env), activeMailQuota(env)]).toEqual([null, null]);
    expect(log).toHaveBeenCalledExactlyOnceWith(
      "mail quota fault, no quota is applied, the fixed mail budgets stay. Check: MAIL_QUOTA_DAY");
    resetMailQuotaLog();
    activeMailQuota(Object.fromEntries([...Object.values(E), "MAIL_QUOTA_PASTED-SECRET"].map((name) => [name, "x"])));
    expect(log).toHaveBeenLastCalledWith("mail quota fault, no quota is applied, the fixed mail budgets stay. Check: "
      + `${Object.values(E).join(" ")} a misspelt MAIL_QUOTA_ name`);
    resetMailQuotaLog();
    expect(activeMailQuota({ [E.enabled]: "1" })).toBeNull();
    expect(log).toHaveBeenLastCalledWith(
      "mail quota is on, but no limit is known; the fixed mail budgets stay");
  });
});
