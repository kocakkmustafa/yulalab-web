/**
 * Kill switch for every live-deleting retention path (WEB-162).
 *
 * `/api/purge` and the daily Netlify caller `purge-daily` are OFF unless the
 * server-side variable YULA_PURGE_ENABLED is exactly the string "1".
 * Unset, empty, "true", "0", " 1" and everything else mean off. The switch is
 * independent of CRON_SECRET and the database role URLs: a deployment that
 * has every secret configured still deletes nothing until a person sets this.
 * Enabling it in production needs the founder's explicit word.
 *
 * Pure and import-free so both the route and the Netlify function can use the
 * one definition. Reads a NAME only; never logs a value.
 */
export function purgeEnabled(env: { YULA_PURGE_ENABLED?: string } = { YULA_PURGE_ENABLED: process.env.YULA_PURGE_ENABLED }): boolean {
  return env.YULA_PURGE_ENABLED === "1";
}
