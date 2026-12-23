import http from "node:http";
import { registerHooks } from "node:module";

/**
 * YL-080: stands in for the built site in tests/opening-rehearsal.test.ts. The site's real route handlers in a process of
 * their own, started by the rehearsal exactly as it starts the build; no page, and nothing runs after an answer.
 *
 * YL-110: the first word names the mail sender this process holds, whatever `src/data/mail-provider-switch.ts` says today:
 * a built site has it as a constant, so the rehearsal needs a process for each of the two.
 * With a second word "pages" it also answers every other address with a small made-up page, for the load tool; with "slow"
 * the task before a form takes 2.5 seconds, as on a busy computer.
 */
const [sender, ...rest] = process.argv.slice(2);
const [port, withPages, slow] = [rest.at(-1), rest.length === 2 && rest[0] === "pages", rest.length === 2 && rest[0] === "slow"];
if (sender !== "sendgrid" && sender !== "google") throw new Error("rehearsal site: sendgrid or google");
registerHooks({
  resolve: (specifier, context, next) =>
    next(specifier === "@/data/mail-provider-switch" ? new URL(`./sender-switch-${sender}.ts`, import.meta.url).href : specifier, context),
});
const ROUTES: Record<string, () => Promise<Record<string, unknown>>> = {
  "/api/leads": () => import("@/app/api/leads/route"),
  "/api/data-request": () => import("@/app/api/data-request/route"),
  "/api/data-request/complete": () => import("@/app/api/data-request/complete/route"),
  "/api/challenge": () => import("@/app/api/challenge/route"),
  "/api/mail": () => import("@/app/api/mail/route"),
  "/api/purge": () => import("@/app/api/purge/route"),
  "/api/health/jobs": () => import("@/app/api/health/jobs/route"),
};
const server = http.createServer((incoming, outgoing) => {
  const chunks: Buffer[] = [];
  incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
  incoming.on("end", () => {
    const url = new URL(incoming.url ?? "/", "http://127.0.0.1");
    const body = Buffer.concat(chunks);
    void (async () => {
      if (url.pathname === "/api/health") return Response.json({ ok: true });
      if (withPages && !(url.pathname in ROUTES)) {
        const locale = /^\/(en|es-419|pt-BR|de|fr|ja|ar|it|ko|id|pl|hi|zh-Hans)(?=\/|$)/.exec(url.pathname)?.[1] ?? "tr";
        return new Response(`<!doctype html><html lang="${locale}"><link rel="canonical" href="https://yulalab.com${url.pathname}"/></html>`, { headers: { "x-nextjs-cache": "HIT" } });
      }
      if (slow && url.pathname === "/api/challenge") await new Promise((resolve) => setTimeout(resolve, 2_500));
      const route = await ROUTES[url.pathname]?.();
      const handler = route?.[incoming.method ?? ""] as ((request: Request) => Promise<Response>) | undefined;
      if (!handler) return new Response(null, { status: 404 });
      return handler(new Request(url, { method: incoming.method, headers: incoming.headers as Record<string, string>, ...(body.length ? { body } : {}) }));
    })().then(async (answer) => {
      outgoing.writeHead(answer.status, Object.fromEntries(answer.headers)).end(Buffer.from(await answer.arrayBuffer()));
    }, (error: unknown) => { console.error("rehearsal site", error); outgoing.writeHead(500).end(); });
  });
});
// Read before the first request: translating a file would hold up everything else, the database's answers included.
void (async () => {
  for (const load of Object.values(ROUTES)) await load();
  server.listen(Number(port), "127.0.0.1");
})();
process.on("SIGTERM", () => { server.closeAllConnections(); server.close(() => process.exit(0)); });
