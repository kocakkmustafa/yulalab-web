// WEB-184: yerel Cloudflare onizlemesini (wrangler dev) olcer, JSON yazar.
//   node scripts/cloudflare-preview-measure.mjs <taban-url> <cikti.json> [_headers-yolu]
// Yalniz verilen tabana istek atar (yerel). Hesap, kimlik, canli istek yok.
import { readFileSync, writeFileSync } from "node:fs";

const [base, outPath, headersPath = ".open-next/assets/_headers"] = process.argv.slice(2);
if (!base || !outPath) {
  console.error("kullanim: node scripts/cloudflare-preview-measure.mjs <taban-url> <cikti.json> [_headers]");
  process.exit(64);
}
if (!/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/?$/.test(base)) {
  console.error("yalniz yerel taban kabul edilir");
  process.exit(64);
}

const LOCALES = ["en", "es-419", "pt-BR", "de", "fr", "ja", "ar", "it", "ko", "id", "pl", "hi", "zh-Hans"];
const SECURITY = [
  "strict-transport-security",
  "x-content-type-options",
  "x-frame-options",
  "permissions-policy",
  "referrer-policy",
  "content-security-policy",
];

// _headers -> verilen yol icin beklenen baslik kumesi (dosya sirasi; `! X` onceki kurali geri alir).
function parseHeaders(text) {
  const rules = [];
  let cur = null;
  for (const raw of text.split("\n")) {
    if (!raw.trim() || raw.startsWith("#")) continue;
    if (!/^\s/.test(raw)) {
      cur = { pattern: raw.trim(), set: [], unset: [] };
      rules.push(cur);
    } else if (cur) {
      const line = raw.trim();
      if (line.startsWith("!")) cur.unset.push(line.slice(1).trim().toLowerCase());
      else {
        const i = line.indexOf(":");
        cur.set.push([line.slice(0, i).trim().toLowerCase(), line.slice(i + 1).trim()]);
      }
    }
  }
  return rules;
}
function patternToRegex(p) {
  const esc = p.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/:[A-Za-z]+/g, "[^/]+");
  return new RegExp(`^${esc}$`);
}
function expectedHeaders(rules, pathname) {
  const h = new Map();
  for (const r of rules) {
    if (!patternToRegex(r.pattern).test(pathname)) continue;
    for (const k of r.unset) h.delete(k);
    for (const [k, v] of r.set) h.set(k, h.has(k) ? `${h.get(k)}, ${v}` : v);
  }
  return h;
}

const rules = parseHeaders(readFileSync(headersPath, "utf8"));
const results = { base, generatedAt: new Date().toISOString(), checks: {} };

async function get(path, opts = {}) {
  const res = await fetch(new URL(path, base), { redirect: "manual", ...opts });
  const text = opts.method === "HEAD" ? "" : await res.text();
  return { res, text };
}
function record(group, entry) {
  (results.checks[group] ??= []).push(entry);
}

// 1) ana sayfa + 14 dil koku (EN oneksiz, digerleri /<dil>)
for (const p of ["/", ...LOCALES.filter((l) => l !== "en").map((l) => `/${l}`)]) {
  const { res } = await get(p);
  record("kokler", { path: p, status: res.status, ok: res.status === 200 });
}
// /en eski adres: sayfa basina bir _redirects kurali, tek adimda oneksiz adrese
for (const p of ["/en", "/en/lab"]) {
  const { res } = await get(p);
  record("en_eski_adres", { path: p, status: res.status, location: res.headers.get("location") });
}

// 2) ornek statik sayfalar
for (const p of ["/lab", "/tr/manifesto", "/de/privacy"]) {
  const { res } = await get(p);
  record("statik", { path: p, status: res.status, ok: res.status === 200 });
}

// 3) portfolio-registry CORS
{
  const { res } = await get("/portfolio-registry.json");
  const acao = res.headers.get("access-control-allow-origin");
  record("registry_cors", {
    path: "/portfolio-registry.json",
    status: res.status,
    "access-control-allow-origin": acao,
    ok: res.status === 200 && acao === "https://links.yulalab.com",
  });
}

// 4) bes yonlendirme
for (const [p, to, code] of [
  ["/projects/burunfarki", "/projects", 308],
  ["/privacy/ostinato", "/privacy/motion", 308],
  ["/delete-account/braavolabs", "https://www.braavolabs.com/legal/account-deletion", 308],
  ["/case-studies", "/lab", 307],
  ["/tr/case-studies/ornek", "/tr/lab", 307],
]) {
  const { res } = await get(p);
  const loc = res.headers.get("location");
  record("yonlendirme", {
    path: p,
    status: res.status,
    location: loc,
    beklenen: { code, to },
    ok: res.status === code && !!loc && (loc === to || loc.endsWith(to)),
  });
}

// 5) gercek 404
for (const p of ["/yok-boyle-bir-sayfa", "/tr/yok-boyle-bir-sayfa"]) {
  const { res } = await get(p);
  record("404", { path: p, status: res.status, ok: res.status === 404 });
}

// 6) Lab demo sayfalari acik mi
for (const p of ["/lab", "/tr/lab"]) {
  const { res, text } = await get(p);
  const i = text.indexOf('data-testid="lab-demos"');
  const seg = i >= 0 ? text.slice(i, text.indexOf("</ul>", i)) : "";
  const items = (seg.match(/<li[\s>]/g) ?? []).length;
  record("lab_demo", { path: p, status: res.status, demoKutusu: i >= 0, kartSayisi: items, ok: res.status === 200 && items === 3 });
}

// 7) guvenlik basliklari: gercek yanit vs _headers beklentisi
for (const p of ["/", "/tr", "/lab", "/tr/manifesto", "/data-request/verify", "/yok-boyle-bir-sayfa"]) {
  const { res } = await get(p);
  const exp = expectedHeaders(rules, p);
  const fark = {};
  for (const k of SECURITY) {
    const got = res.headers.get(k);
    const want = exp.get(k) ?? null;
    if ((got ?? null) !== want) fark[k] = { beklenen: want, gelen: got };
  }
  record("guvenlik_basliklari", { path: p, status: res.status, ok: Object.keys(fark).length === 0, fark });
}

const all = Object.values(results.checks).flat();
const bad = Object.entries(results.checks).flatMap(([g, a]) => a.filter((e) => e.ok === false).map((e) => ({ g, path: e.path })));
results.ozet = {
  toplam: all.filter((e) => "ok" in e).length,
  gecen: all.filter((e) => e.ok === true).length,
  kalan: bad,
};
writeFileSync(outPath, JSON.stringify(results, null, 2) + "\n");
console.log(JSON.stringify(results.ozet));
