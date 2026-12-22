/**
 * Stands in for `next/server` in this Worker (`alias` in wrangler.jsonc). The purge route uses only
 * `NextResponse.json`, which is the standard `Response.json`; the real module would bring Next itself along.
 * tests/purge-worker.test.ts turns red if the route starts to use more of it.
 */
export const NextResponse = { json: (body: unknown, init?: ResponseInit): Response => Response.json(body, init) };
