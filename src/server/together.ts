import type { PoolClient } from "pg";

/**
 * One connection of a transaction. `pipeline`: the driver sends the next question without waiting for the answer to the
 * last one (db.ts switches it on). PostgreSQL answers them in their order, each with a view of its own of what is stored.
 */
export type Asking = Pick<PoolClient, "query"> & { readonly pipeline?: boolean };

/**
 * YL-092: BEGIN with the time a form waits for one answer, told to the database too: it ends a question nobody waits for any
 * more, also one that waits for a lock, and the connection is free. A form that falls silent between two questions is ended after
 * SILENT_MS, longer than a form waits for any answer: with the lock of all forms in its hand it would stop them all. A COMMIT
 * under way is not cut off by either. SET LOCAL ends with the transaction; one message, no trip more.
 */
const SILENT_MS = 5_000;
export const beginWithin = (ms: number) =>
  `BEGIN; SET LOCAL statement_timeout = ${ms}; SET LOCAL idle_in_transaction_session_timeout = ${SILENT_MS}`;

/**
 * YL-092: asks these questions in their order, in one trip to the database where the connection can do that, otherwise one
 * after the other. What is asked while the lock of all forms is held costs one way there and back and not one per question.
 *
 * In one trip a question cannot use the answer to an earlier one of the same list, and all of them are asked: if one
 * fails inside a transaction, PostgreSQL refuses the later ones and turns a COMMIT among them into a ROLLBACK, unless a
 * ROLLBACK TO SAVEPOINT stands between them. The error is the one of the first that failed, given when all are answered.
 */
export async function together<T extends readonly (() => unknown)[]>(
  db: { readonly pipeline?: boolean }, questions: readonly [...T],
): Promise<{ [K in keyof T]: Awaited<ReturnType<T[K]>> }> {
  type Answers = { [K in keyof T]: Awaited<ReturnType<T[K]>> };
  const answers: unknown[] = [];
  if (db.pipeline) {
    for (const one of await Promise.allSettled(questions.map(async (ask) => ask()))) {
      if (one.status === "rejected") throw one.reason;
      answers.push(one.value);
    }
    return answers as Answers;
  }
  for (const ask of questions) answers.push(await ask());
  return answers as Answers;
}
