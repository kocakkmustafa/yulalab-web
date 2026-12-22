/**
 * YL-078: raises the control error once, on this machine only (refused with NODE_ENV=production).
 *   ERROR_REPORTS_ENABLED=1 pnpm exec tsx scripts/ops/control-error.ts   -> exactly one line, class "control"
 *   pnpm exec tsx scripts/ops/control-error.ts                           -> no line
 */
import { onRequestError } from "../../src/instrumentation";
import { raiseControlError } from "../../src/server/error-report";

void raiseControlError(onRequestError as Parameters<typeof raiseControlError>[0]);
