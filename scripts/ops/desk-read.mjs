/**
 * What the desk may read, and how (docs/operations/desk-read.md). Only ever read: every look is one READ ONLY transaction, with the
 * login of db/operations/access-desk.sql, which the database itself holds to open messages and confirmed, open requests.
 *
 * "No access" must never look like "nothing waits": before a number is believed, the same transaction holds both tables and proves that
 * this login reads exactly what it should in our schema (its columns, its own two row rules and no other). Whatever fails is a DeskError with a fixed sentence: nothing of
 * the driver's text, which can repeat an address or a row, goes further than its short code.
 */
import { readFileSync } from "node:fs";
import { isIP } from "node:net";

const RULE = "yulalab_desk_read";
/** The columns of access-desk.sql, and its two row rules as PostgreSQL prints them. */
export const SEEN = {
  leads: {
    columns: ["id", "created_at", "name", "email", "company", "intent", "product_slug", "message", "display_locale", "retention_until"],
    rule: "((status <> 'closed'::text) AND (retention_until > now()))",
  },
  data_requests: {
    columns: ["id", "created_at", "email", "request_type", "product", "display_locale"],
    rule: "((verification_state = 'verified'::text) AND (completed_at IS NULL) AND (created_at > (now() - '90 days'::interval)))",
  },
};

/** Its text is ours and may be shown. */
export class DeskError extends Error {
  constructor(text, code = "") {
    super(text);
    this.name = "DeskError";
    this.code = code;
  }
}

const NO_NET = ["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EHOSTUNREACH", "ENETUNREACH", "EPIPE", "57P01", "57P02", "57P03"];
const NOT_THEM = /EPROTO|CERT|SIGNED|TLS|SSL|VERIFY|ISSUER/;
/** Every failure in one of our own sentences. */
export function inWords(error) {
  if (error instanceof DeskError) return error;
  const code = /^[A-Z0-9_]{1,60}$/.test(String(error?.code ?? "")) ? String(error.code) : "";
  if (NO_NET.includes(code) || !code && /timeout|terminated|not queryable|closed/i.test(String(error?.message ?? ""))) return new DeskError("Veritabanına ulaşılamadı. İnternetini denetle, sonra yeniden aç.", code || "BAGLANTI");
  if (NOT_THEM.test(code) || /does not support SSL/i.test(String(error?.message ?? ""))) return new DeskError("Karşıdaki sunucunun bizim veritabanımız olduğu doğrulanamadı. Hiçbir şey okunmadı. Yeniden deneme, bize haber ver.", code || "SSL");
  if (code === "28P01") return new DeskError("Parola kabul edilmedi. Kurulumu bir kez daha yap ve okuma parolasını yeniden yaz.", code);
  if (code === "28000") return new DeskError("Bu okuma girişi kapalı ya da yok. Bize haber ver.", code);
  if (code === "3D000") return new DeskError("Bu adreste bizim veritabanımız yok. Bize haber ver.", code);
  if (code === "53300") return new DeskError("Aynı anda çok fazla pencere açık. Ötekileri kapat, bir dakika sonra yeniden aç.", code);
  if (["42501", "42P01", "42703", "3F000"].includes(code)) return new DeskError("Bu girişin okuma izni eksik. Bize haber ver.", code);
  return new DeskError("Kayıtlar okunamadı. Bize haber ver.", code);
}

const LOCAL = ["localhost", "127.0.0.1"];
/** Where to, with which certificate. The names were checked by faults() of scripts/db/new-database.mjs. */
export function connectionOf(it, password) {
  // With a bare number as address the certificate would be compared with another name than the server's.
  if (isIP(it.host) && !LOCAL.includes(it.host)) throw new DeskError("Adların dosyasında sunucunun adı yerine bir sayı var. Bize haber ver.", "ADRES");
  return {
    host: it.host, port: it.port, database: it.database, user: `${it.desk_role}${it.login_suffix ?? ""}`, password,
    // Always checked, whatever NODE_TLS_REJECT_UNAUTHORIZED says; only a database of this very computer has no certificate.
    ssl: LOCAL.includes(it.host) ? false : { rejectUnauthorized: true, ...(it.certificate === "system" ? {} : { ca: readFileSync(it.certificate, "utf8") }) },
    connectionTimeoutMillis: 15_000, query_timeout: 30_000, options: "", application_name: "yulalab desk",
  };
}

const PROOF = `
  SELECT r.rolname::text AS me, r.rolsuper OR r.rolbypassrls OR EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members m WHERE m.member = r.oid) AS wide, c.relrowsecurity AND c.relforcerowsecurity AS ruled,
         has_any_column_privilege(c.oid, 'INSERT, UPDATE') OR has_table_privilege(c.oid, 'DELETE, TRUNCATE') AS changes,
         (SELECT bool_and(has_column_privilege(c.oid, k, 'SELECT')) FROM unnest($2::text[]) k) AS reads,
         coalesce((SELECT json_agg(json_build_array(p.polname, p.polcmd, p.polpermissive, pg_get_expr(p.polqual, p.polrelid))) FROM pg_catalog.pg_policy p
                    WHERE p.polrelid = c.oid AND p.polroles && ARRAY[0::oid, r.oid] AND p.polcmd IN ('r', '*')), '[]') AS rules
    FROM pg_catalog.pg_roles r, pg_catalog.pg_class c WHERE r.rolname = current_user AND c.oid = to_regclass($1)`;

const EXTRA = `
  SELECT pg_catalog.pg_is_in_recovery() AS old, EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
     WHERE c.relnamespace = (SELECT oid FROM pg_catalog.pg_namespace WHERE nspname = $1) AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
       AND has_column_privilege(c.oid, a.attnum, 'SELECT') AND c.relname || '.' || a.attname <> ALL ($2::text[])) AS extra`;

/** `Client` is pg's; given in, so that this file loads without it and a missing installation can be told in words. */
export async function openDesk(Client, it, password) {
  const client = new Client(connectionOf(it, password));
  client.on("error", () => {}); // A lost connection fails the next look, which is told.
  const at = (table) => `"${it.schema}".${table}`;

  async function look(ask) {
    try {
      await client.query("BEGIN TRANSACTION ISOLATION LEVEL READ COMMITTED READ ONLY");
      // First a look at both: from here to the end nobody can change their rules, and the proof below sees them as they are.
      for (const table of Object.keys(SEEN)) await client.query(`SELECT id FROM ${at(table)} LIMIT 0`);
      const { rows: [{ old, extra }] } = await client.query(EXTRA, [it.schema, Object.entries(SEEN).flatMap(([table, { columns }]) => columns.map((one) => `${table}.${one}`))]);
      if (old) throw new DeskError("Bu, veritabanının geriden gelen bir eşi, bu yüzden sayıya güvenilmez. Bize haber ver.", "ESKI");
      if (extra) throw new DeskError("Bu giriş gerekenden fazlasını okuyabiliyor. Hiçbir şey okunmadı. Bize haber ver.", "GENIS");
      for (const [table, { columns, rule }] of Object.entries(SEEN)) {
        const { rows: [one] } = await client.query(PROOF, [at(table), columns]);
        if (!one) throw new DeskError("Kayıtların tablosu bulunamadı. Bize haber ver.", "TABLO");
        if (one.me !== it.desk_role || one.wide || one.changes) throw new DeskError("Bu giriş okumaktan fazlasını yapabiliyor ya da başka bir giriş. Hiçbir şey okunmadı. Bize haber ver.", "GENIS");
        if (!one.reads || !one.ruled || JSON.stringify(one.rules) !== JSON.stringify([[RULE, "r", true, rule]])) {
          throw new DeskError("Bu girişin izinleri olması gerektiği gibi değil, bu yüzden sayıya güvenilmez. Bize haber ver.", "IZIN");
        }
      }
      return await ask();
    } catch (error) {
      throw inWords(error);
    } finally {
      await client.query("ROLLBACK").catch(() => {});
    }
  }
  const rows = async (sql, values) => (await client.query(sql, values)).rows;

  try {
    await client.connect();
  } catch (error) {
    await client.end().catch(() => {});
    throw inWords(error);
  }
  return {
    /** Newest message first, oldest request first: that one's time runs out first. No name, address or text yet. */
    list: () => look(async () => ({
      place: `${it.database}, ${it.host}`,
      now: (await rows("SELECT now() AS now"))[0].now,
      requests: await rows(`SELECT id::text, created_at, request_type, product FROM ${at("data_requests")} ORDER BY created_at, id`),
      messages: await rows(`SELECT id::text, created_at, intent, product_slug FROM ${at("leads")} ORDER BY created_at DESC, id`),
    })),
    /** One of them whole; null: not there any more. */
    message: (id) => look(async () => (await rows(`SELECT ${SEEN.leads.columns.join(", ")} FROM ${at("leads")} WHERE id = $1`, [id]))[0] ?? null),
    request: (id) => look(async () => (await rows(`SELECT ${SEEN.data_requests.columns.join(", ")}, now() AS now FROM ${at("data_requests")} WHERE id = $1`, [id]))[0] ?? null),
    close: () => client.end().catch(() => {}),
  };
}
