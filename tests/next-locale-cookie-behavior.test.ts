import { describe, expect, it, vi } from "vitest";
// WEB-216. The privacy notice (YENİ-32) says NEXT_LOCALE lasts for the browser
// session. That holds only while the cookie settings next-intl actually applies
// carry no maxAge/expires. This resolves the repo's routing object through
// next-intl's own receiveRoutingConfig (the function its middleware runs to
// merge defaults), so a library default change is seen, unlike a source grep.
//
// Why not run src/middleware.ts: next-intl's middleware imports "next/server"
// without an extension and vitest externalizes it, so it fails to resolve
// (ERR_MODULE_NOT_FOUND) here; fixing that needs a vitest.config change, out of
// scope. receiveRoutingConfig is not in next-intl's public exports map, hence
// the file-path import (pure ESM, no imports of its own).
import { routing } from "@/i18n/routing";
// @ts-expect-error internal module without types
import { receiveRoutingConfig } from "../node_modules/next-intl/dist/esm/production/routing/config.js";

const resolved = receiveRoutingConfig(routing) as { localeCookie: false | Record<string, unknown> };

describe("NEXT_LOCALE cookie is a session cookie (resolved config, WEB-216)", () => {
  it("the resolved localeCookie is enabled, named NEXT_LOCALE, SameSite=lax", () => {
    expect(resolved.localeCookie).toMatchObject({ name: "NEXT_LOCALE", sameSite: "lax" });
  });

  it("is Secure in a production build and never a false `secure` (YL-033)", async () => {
    expect(resolved.localeCookie).not.toHaveProperty("secure");
    vi.stubEnv("NODE_ENV", "production");
    vi.resetModules();
    const { routing: production } = await import("@/i18n/routing");
    vi.unstubAllEnvs();
    expect(receiveRoutingConfig(production).localeCookie).toEqual({ name: "NEXT_LOCALE", sameSite: "lax", secure: true });
  });

  it("the resolved localeCookie has no maxAge or expires", () => {
    const cookie = resolved.localeCookie as Record<string, unknown>;
    expect(cookie).toBeTruthy();
    expect(cookie).not.toHaveProperty("maxAge");
    expect(cookie).not.toHaveProperty("expires");
  });
});
