// YL-032 slice b: Worker entry with ready Turkish files behind the site. Both wrangler profiles name
// it, and their guards require it (docs/cloudflare-preview.md, "Turkish pages"). A custom entry around
// the generated one is
// OpenNext's documented way: https://opennext.js.org/cloudflare/howtos/custom-worker (read 2026-12-22).
// `.open-next/worker.js` is written by `opennextjs-cloudflare build`.
import app from "../.open-next/worker.js";
import { withReadyFiles } from "./cloudflare-ready-files.mjs";

const worker = withReadyFiles(app);
export default worker;
