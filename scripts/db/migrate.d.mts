export const EXIT: Readonly<{ OK: 0; STOP: 1; REFUSED: 2; USAGE: 3 }>;
export const LEDGER_TABLE: string;
export const SKIP_AFTER_0006: string;
export const PLAN_BEGIN: string;
export const PLAN_END: string;
export class RunnerStop extends Error {
  code: number;
  constructor(message: string, code?: number);
}
export type OrderEntry = { file: string; runner: string | null; sql: string; sha256: string };
export type LedgerRow = { name: string; sha256: string; mode: "applied" | "baseline" };
export type Classified = {
  entries: { file: string; status: "applied" | "baseline" | "pending" | "skipped"; sha256: string }[];
  problems: { kind: "belirsiz" | "ozet-uyusmazligi" | "bosluk"; file: string; detail: string }[];
};
export function sha256(bytes: Uint8Array | string): string;
export function loadOrder(orderPath: string, migrationsDir: string): OrderEntry[];
export function stripOwnTransaction(sql: string, file: string): string;
export function parseTarget(url: string):
  | { error: string; host?: undefined; config?: undefined }
  | { error?: undefined; host: string; sslmode: "disable" | "verify-full" | null; config: Record<string, unknown> };
export function isLocalHost(host: string): boolean;
export function writeGuard(env: Record<string, string | undefined>, url: string, throwawayDb?: string): string | null;
export function withHostCheck(config: Record<string, unknown>): Record<string, unknown>;
export function ambientRefusal(env: Record<string, string | undefined>): string | null;
export type Target = { host: string; sslmode: "disable" | "verify-full" | null; config: Record<string, unknown> };
export function trustRefusal(env: Record<string, string | undefined>, target: Target, execArgv?: string[], throwawayDb?: string): string | null;
export const THROWAWAY_FLAG: "--throwaway-db";
export function tlsRefusal(throwawayDb: string | undefined, target: Target): string | null;
export function classify(order: { file: string; runner: string | null; sha256: string }[], rows: LedgerRow[]): Classified;
export function parseArgs(argv: string[]): { mode: string; files: string[]; confirm: boolean; throwawayDb: string | undefined };
export function main(
  argv: string[],
  env?: Record<string, string | undefined>,
  deps?: { out?: (line: string) => void; connect?: (url: string, config: Record<string, unknown>) => Promise<unknown> },
): Promise<number>;
