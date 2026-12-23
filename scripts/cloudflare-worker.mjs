// YL-032 slice b: Worker entry with ready Turkish files behind the site. Both wrangler profiles name
// it, and their guards require it (docs/cloudflare-preview.md, "Turkish pages"). A custom entry around
// the generated one is
// OpenNext's documented way: https://opennext.js.org/cloudflare/howtos/custom-worker (read 2026-12-22).
// `.open-next/worker.js` is written by `opennextjs-cloudflare build`.
import { env } from "cloudflare:workers";
import { runWithCloudflareRequestContext } from "../.open-next/cloudflare/init.js";
import app from "../.open-next/worker.js";
import { withReadyFiles } from "./cloudflare-ready-files.mjs";
import { startServer } from "./cloudflare-start.mjs";

startServer({ env, prepare: runWithCloudflareRequestContext, load: () => import("../.open-next/server-functions/default/handler.mjs") });

const worker = withReadyFiles(app);
export default worker;
