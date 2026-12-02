import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const read = (file: string) => readFileSync(join(process.cwd(), file), "utf8");

/**
 * WEB-087: ProjectStrip is a server component. When it imported STATUS_PILL_KEY
 * from the "use client" StatusPill module, the value arrived as a client
 * reference (undefined at lookup) and `t(undefined)` threw MISSING_MESSAGE 686
 * times in `next build`. The mapping must stay in a module without the
 * directive, and no server-side code may take it from a client file.
 */
describe("STATUS_PILL_KEY stays server-safe", () => {
  it("lives in a module without the client directive", () => {
    expect(read("src/lib/status-pill-key.ts")).not.toMatch(/^\s*["']use client["']/m);
  });

  it("is imported by ProjectStrip and StatusPill from that module, and not re-exported by the client file", () => {
    expect(read("src/components/projects/ProjectStrip.tsx")).toContain('from "@/lib/status-pill-key"');
    const pill = read("src/components/common/StatusPill.tsx");
    expect(pill).toContain('from "@/lib/status-pill-key"');
    expect(pill).not.toMatch(/export\s+(const|\{)[^;]*STATUS_PILL_KEY/);
  });
});
