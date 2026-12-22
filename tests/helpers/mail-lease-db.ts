import { readFileSync } from "node:fs";
import path from "node:path";
import { Client, type Pool, type PoolClient } from "pg";
import type { ClientSource } from "@/server/mail-budget";

const DRAIN_SQL = ["0014_mail_drain_lease.sql", "0015_mail_send_marker.sql"]
  .map((file) => readFileSync(path.resolve(import.meta.dirname, "../../db/migrations", file), "utf8")).join("\n");

/** Migrations 0014 and 0015 on the pool's schema. A suite that drains as the superuser needs no role of its own: pg_monitor always exists. */
export async function applyMailDrainMigrations(pool: Pool, mailRole = "pg_monitor"): Promise<void> {
  await pool.query(`BEGIN; SELECT set_config('yulalab.mail_role', '${mailRole}', true); ${DRAIN_SQL} COMMIT;`);
}

/**
 * Imitates a transaction pooler (Hyperdrive) at its worst: every statement outside a transaction, and
 * every transaction, runs on a NEW server connection, so anything kept in the session is gone.
 */
export function transactionPooler(connectionString: string): ClientSource {
  return {
    async connect() {
      let server: Client | undefined;
      let inTransaction = false;
      const drop = async () => { const old = server; server = undefined; await old?.end(); };
      return {
        async query(text: string, values?: unknown[]) {
          if (!server) { server = new Client({ connectionString }); await server.connect(); }
          if (text.startsWith("BEGIN")) inTransaction = true;
          try {
            return await server.query(text, values);
          } finally {
            if (/^(COMMIT|ROLLBACK)/.test(text)) inTransaction = false;
            if (!inTransaction) await drop();
          }
        },
        release: () => void drop(),
      } as unknown as PoolClient;
    },
  };
}
