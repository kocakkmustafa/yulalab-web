import { vi } from "vitest";

/** YL-MOVE1: import this FIRST in a test whose result must not change on the day of the move. That day: host-text.test.tsx. */
vi.mock("@/data/host-move", () => ({ HOST_MOVE_DAY: null }));
