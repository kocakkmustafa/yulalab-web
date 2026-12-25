// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { startAnchorEntries } from "@/lib/anchor-entries";

// YL-085: an entry made by a plain anchor is handed to the router, once, and only for the page that is open.
let stop: () => void;
let replace: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  window.history.replaceState(null, "", "/en/support");
  stop = startAnchorEntries();
  replace = vi.spyOn(window.history, "replaceState");
});
afterEach(() => {
  stop();
  replace.mockRestore();
});

const arrive = (state: unknown, address: string, from = "/en/support") => {
  window.history.pushState(state, "", address);
  window.dispatchEvent(new HashChangeEvent("hashchange", { oldURL: new URL(from, window.location.origin).href, newURL: window.location.href }));
};

it("writes the entry of a plain anchor again, with its address", () => {
  arrive(null, "/en/support#main-content");
  expect(replace.mock.calls).toEqual([[null, "", `${window.location.origin}/en/support#main-content`]]);
});

it("keeps what another part of the page has already stored in the entry", () => {
  arrive({ own: 1 }, "/en/support#main-content");
  expect(replace).toHaveBeenCalledWith({ own: 1 }, "", window.location.href);
});

it("leaves an entry of the router and an entry of another page alone", () => {
  arrive({ __NA: true }, "/en/support#ostinato");
  arrive(null, "/en/consulting#consulting-contact");
  expect(replace).not.toHaveBeenCalled();
});

it("does nothing after it was stopped", () => {
  stop();
  arrive(null, "/en/support#main-content");
  expect(replace).not.toHaveBeenCalled();
});
