import { defineCloudflareConfig } from "@opennextjs/cloudflare";
import staticAssetsIncrementalCache from "@opennextjs/cloudflare/overrides/incremental-cache/static-assets-incremental-cache";

// WEB-184 / YENI-17: sayfalar derleme aninda uretilir ve varliklar (Workers Static Assets) icinden
// salt-okunur onbellekten verilir; boylece Worker her istekte render etmez (Free plan 10 ms CPU).
// Sitede ISR yok, salt-okunur yeterli. Baglama/hesap kaynagi YOK (R2/KV/D1 yok).
// Etiket onbellegi ve kuyruk hesap kaynagi istemeyen varsayilanda ("dummy").
export default defineCloudflareConfig({
  incrementalCache: staticAssetsIncrementalCache,
  enableCacheInterception: true,
});
