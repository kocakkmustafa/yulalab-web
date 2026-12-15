import { defineCloudflareConfig } from "@opennextjs/cloudflare";

// WEB-184: artimli onbellek, etiket onbellegi ve kuyruk hesap kaynagi istemeyen
// varsayilanda ("dummy"). R2/KV/D1 baglamasi YOK; hesapli secim YENI-17'de.
export default defineCloudflareConfig();
