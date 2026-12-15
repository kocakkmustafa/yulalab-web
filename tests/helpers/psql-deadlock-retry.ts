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
 */
export type PsqlResult = {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: Error;
};

/** psql is run with `--set=VERBOSITY=verbose`, so the SQLSTATE is printed. */
const DEADLOCK_VICTIM = /^(?:psql:.*:\d+: )?ERROR:\s+40P01:/m;

export function isDeadlockVictim(result: PsqlResult): boolean {
  return result.status !== 0 && !result.error && DEADLOCK_VICTIM.test(result.stderr);
}

export function retryOnDeadlockVictim(
  run: () => PsqlResult,
  maxAttempts = 5,
): PsqlResult {
  let result = run();
  for (let attempt = 1; attempt < maxAttempts && isDeadlockVictim(result); attempt += 1) {
    result = run();
  }
  return result;
}
