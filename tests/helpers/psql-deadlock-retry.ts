/**
 * Bounded retry for a psql run that was chosen as a deadlock victim.
 *
 * Why this exists (WEB-230): apply-0001-0004-atomic.sql takes SHARE ROW
 * EXCLUSIVE on pg_namespace, pg_class, pg_proc, ... in that order. PostgreSQL's
 * autovacuum worker runs `ANALYZE pg_catalog.pg_proc` (SHARE UPDATE EXCLUSIVE
 * on pg_proc, which conflicts with SHARE ROW EXCLUSIVE) and then needs ROW
 * EXCLUSIVE on pg_class to store the statistics. If it starts between the
 * apply's pg_class lock and its pg_proc lock, the two wait on each other and
 * the server aborts one with SQLSTATE 40P01. The worker is a server background
 * process the test cannot coordinate with or switch off, and the poll in the
 * suite cannot close that window, so the only sound handling is to retry the
 * whole script. The script is a single BEGIN..COMMIT transaction: an aborted
 * attempt leaves no state behind, so a retry is exact.
 *
 * Only SQLSTATE 40P01 is retried. Every other failure (any other code, a
 * non-zero exit without a 40P01 line, a spawn error) is returned on the first
 * attempt, unchanged, so a real apply/rollback failure is never swallowed.
 *
 * When every attempt is a 40P01 victim the helper throws (WEB-235): returning
 * the last failed result let a caller that does not inspect it carry on as if
 * the script had been applied.
 */
export type PsqlResult = {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: Error;
  signal?: NodeJS.Signals | null;
};

/** psql is run with `--set=VERBOSITY=verbose`, so the SQLSTATE is printed. */
const DEADLOCK_VICTIM = /^(?:psql:.*:\d+: )?ERROR:\s+40P01:/m;

export function isDeadlockVictim(result: PsqlResult): boolean {
  // psql with ON_ERROR_STOP exits 3 on a script error; a process killed by a
  // signal (timeout, OOM) is never retried.
  return (
    result.status === 3 &&
    !result.signal &&
    !result.error &&
    DEADLOCK_VICTIM.test(result.stderr)
  );
}

function warnRetry(result: PsqlResult, attempt: number, maxAttempts: number): void {
  console.warn(
    `psql deadlock victim (40P01): retrying, attempt ${attempt + 1}/${maxAttempts}\n${result.stderr}`,
  );
}

function giveUp(result: PsqlResult, maxAttempts: number): Error {
  return new Error(
    `psql deadlock victim (40P01): gave up after ${maxAttempts} attempts\n${result.stderr}`,
  );
}

export function retryOnDeadlockVictim(
  run: () => PsqlResult,
  maxAttempts = 5,
): PsqlResult {
  let result = run();
  for (let attempt = 1; attempt < maxAttempts && isDeadlockVictim(result); attempt += 1) {
    warnRetry(result, attempt, maxAttempts);
    result = run();
  }
  if (isDeadlockVictim(result)) throw giveUp(result, maxAttempts);
  return result;
}

/**
 * Same policy for a caller that must await something before each attempt (for
 * example waiting for the catalog writers to go quiet, or an async child).
 */
export async function retryOnDeadlockVictimAsync(
  run: () => Promise<PsqlResult>,
  maxAttempts = 5,
): Promise<PsqlResult> {
  let result = await run();
  for (let attempt = 1; attempt < maxAttempts && isDeadlockVictim(result); attempt += 1) {
    warnRetry(result, attempt, maxAttempts);
    result = await run();
  }
  if (isDeadlockVictim(result)) throw giveUp(result, maxAttempts);
  return result;
}
