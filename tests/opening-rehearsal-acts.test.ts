import "./helpers/sender-sendgrid";
import { beforeAll, describe, expect, it } from "vitest";
import type { Act } from "../scripts/ops/rehearsal/record";
import { walk } from "../scripts/ops/rehearsal/run";
import { requireTestDatabaseUrl } from "./helpers/attribution-db";

/**
 * YL-080: the acts of the opening rehearsal that need no page, against the real route handlers with every migration. The
 * build, the browser and the 42 paths are walked by opening-rehearsal.yml.
 */
const STAND_IN = ["--import", "tsx", "tests/helpers/rehearsal-site.ts"];
let acts: Act[];
beforeAll(async () => {
  ({ acts } = await walk({ postgres: requireTestDatabaseUrl(), browser: null, resting: STAND_IN, command: STAND_IN }));
}, 600_000);
const red = (id: string) => acts.find((act) => act.id === id)?.checks.filter(({ ok }) => !ok);

describe("acts without a page", () => {
  it.each(["staff", "closing", "half-sets"])("%s", (id) => {
    expect(red(id)).toEqual([]);
  });
});
