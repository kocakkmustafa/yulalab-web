/**
 * The Turkish screens of scripts/ops/desk.mjs: from a row to lines of text. What a stranger wrote is made harmless first (nothing in it may
 * steer the Terminal, hide a character or look like a line of ours) and always stands behind a bar.
 */
const SITE = "https://yulalab.com";
const ZONE = "Europe/Istanbul";
const DAY = 86_400_000;
export const LEGAL_DAYS = 30;

const PRODUCTS = { lifeos: "LifeOS", motion: "Ostinato", ostinato: "Ostinato", braavolabs: "Braavolabs", gravita: "Gravita", lissom: "Lissom", jablab: "JabLab", choreia: "Choreia" };
const INTENTS = { product: "ürün hakkında", studio: "stüdyo", partnership: "iş birliği", press: "basın", privacy: "gizlilik" };
export const REQUESTS = { delete: "verilerini silme", access: "verilerini görme", correct: "verilerini düzeltme" };
/** The four words of docs/operations/data-request-completion.md. */
export const RESULTS = {
  delete: [["partly_fulfilled", "Sildik, ama bir kayıt kalıyor (çoğunlukla bu)"], ["fulfilled", "Sildik, hiçbir şey kalmadı"], ["nothing_held", "Bu adresle bir hesap yok, silecek bir şey bulmadık"], ["refused", "Yapmadık, nedenini kişiye yazıyoruz"]],
  access: [["fulfilled", "Verilerini gönderdik"], ["partly_fulfilled", "Bir kısmını gönderdik, kalanın nedenini yazdık"], ["nothing_held", "Bu adresle bizde veri yok"], ["refused", "Göndermedik, nedenini kişiye yazıyoruz"]],
  correct: [["fulfilled", "Düzelttik"], ["partly_fulfilled", "Bir kısmını düzelttik, kalanın nedenini yazdık"], ["nothing_held", "Bu adresle bizde veri yok"], ["refused", "Düzeltmedik, nedenini kişiye yazıyoruz"]],
};

const day = (at) => new Intl.DateTimeFormat("tr-TR", { timeZone: ZONE, dateStyle: "long" }).format(at);
const moment = (at) => new Intl.DateTimeFormat("tr-TR", { timeZone: ZONE, dateStyle: "long", timeStyle: "short" }).format(at);
const product = (slug) => (slug ? PRODUCTS[slug] ?? clean(slug) : "belirtilmemiş");
const language = (code) => {
  try { return code ? new Intl.DisplayNames("tr", { type: "language" }).of(code) : "bilinmiyor"; } catch { return "bilinmiyor"; }
};
/** The number that stands in the note to us (leads.ts, receiptIdFor). */
export const numberOf = (id) => `YL-${id.replaceAll("-", "").slice(0, 8).toUpperCase()}`;

// Controls (ESC among them), everything invisible, and what turns the reading direction. Two joiners and the emoji sign stay: Persian and emoji need them.
const HIDDEN = /[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Cn}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]/gu;
export const clean = (text) => String(text).replace(HIDDEN, (one) => ("\u200C\u200D\uFE0F".includes(one) ? one : ""));
/** An address may be copied into an answer, so a doubtful one is shown with its doubt. */
export const doubtful = (address) => !/^[\x21-\x7E]+$/.test(address) || /["(),:;<>[\\\]]/.test(address);

const graphemes = new Intl.Segmenter("tr", { granularity: "grapheme" });
// Never too small: a line wider than we think would run on without its bar. What a terminal draws smaller only wraps early.
const NARROW = /[\0-\u10FF\u1E00-\u205E\u20A0-\u20BF\u2500-\u257F]/u;
export const width = (text) => [...text].reduce((sum, one) => sum + (NARROW.test(one) ? 1 : 2), 0);
/** Lines no wider than `cols`; a word that is longer is cut. */
export function wrap(text, cols) {
  const out = [];
  for (const part of text.split("\n")) {
    let line = "";
    for (const word of part.split(/(?<= )/)) {
      if (width(line) + width(word.trimEnd()) > cols && line) { out.push(line.trimEnd()); line = ""; }
      if (width(word.trimEnd()) <= cols) { line += word; continue; }
      for (const segment of [...graphemes.segment(word)].flatMap((one) => (width(one.segment) > cols ? [...one.segment] : one.segment))) {
        if (width(line) + width(segment) > cols) { out.push(line); line = ""; }
        line += segment;
      }
    }
    out.push(line.trimEnd());
  }
  return out;
}
const theirs = (text, cols) => String(text).replace(/\r\n?/g, "\n").split("\n").flatMap((line) => wrap(clean(line.replaceAll("\t", "  ")), cols - 4)).map((line) => `  │ ${line}`);
const own = (text, cols) => wrap(text, cols);
const addressLines = (address, cols) => [...theirs(address, cols), ...(doubtful(address)
  ? own("DİKKAT: bu adreste alışılmadık ya da görünmeyen bir işaret var. Kopyalamadan önce bize sor.", cols) : [])];

/** The day by which a request must be answered, and how many days that is. */
export function deadline(created, now) {
  const end = new Date(created.getTime() + LEGAL_DAYS * DAY);
  const left = Math.ceil((end - now) / DAY);
  return `${day(end)} (${left < 0 ? `SÜRE ${-left} GÜN ÖNCE DOLDU` : left === 0 ? "SÜRE BUGÜN DOLUYOR" : `${left} gün kaldı`})`;
}

/** The first page. `entries` is what a typed place in the list means. */
export function listPage({ now, requests, messages, place }) {
  const entries = [...requests.map((row) => ({ kind: "request", id: row.id })), ...messages.map((row) => ({ kind: "message", id: row.id }))];
  const lines = (cols) => [
    "YULA LAB · GELENLER",
    ...own("Yalnız gösterir: hiçbir şeyi değiştirmez, kaydetmez, göndermez.", cols), ...(place ? own(`Baktığı veritabanı: ${place}`, cols) : []), "",
    `Bekleyen veri talebi: ${requests.length}`,
    ...requests.flatMap((row, i) => own(`  ${i + 1}) ${REQUESTS[row.request_type] ?? "?"} · ${product(row.product)} · son gün ${deadline(row.created_at, now)}`, cols)), "",
    `Bekleyen mesaj: ${messages.length}`,
    ...messages.flatMap((row, i) => own(`  ${requests.length + i + 1}) ${numberOf(row.id)} · ${moment(row.created_at)} · ${INTENTS[row.intent] ?? "?"}${row.product_slug ? ` · ${product(row.product_slug)}` : ""}`, cols)),
    ...(messages.length ? ["", ...own("Yanıtladığın mesaj da burada kalır, süresi dolunca kendiliğinden silinir. Yanıtladıklarını Gmail'de Gönderilenler'den bilirsin.", cols)] : []),
  ];
  return { entries, lines };
}

/** What was typed: a place in the list, or the number out of a note. Returns the entries it can mean, or a sentence. */
export function find(typed, entries) {
  const text = typed.trim();
  if (/^\d{1,4}$/.test(text)) return entries[Number(text) - 1] ? [entries[Number(text) - 1]] : "Listede bu sırada bir şey yok.";
  const plain = text.toLowerCase().replaceAll("ı", "i").replace(/[\s‐-―]+/g, "-").replace(/^.*-(?=yl-[0-9a-f]{8}$|[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$)/, ""); // the whole line of the mail may be pasted
  if (/^yl-?(ozet|özet)$/.test(plain)) return "YL-OZET tek bir mesaj değildir: birkaç mesajın özet postasıdır. Mesajların hepsi bu listede.";
  const short = /^(?:yl-?)?([0-9a-f]{8})$/.exec(plain)?.[1];
  const whole = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(plain) ? plain : null;
  if (!short && !whole) return "Bunu anlamadım. Sıra numarasını yaz ya da postadaki numarayı olduğu gibi yapıştır.";
  const found = entries.filter((one) => (whole ? one.id === whole : one.kind === "message" && one.id.startsWith(short)));
  return found.length ? found : "Bu numara bekleyenler arasında yok. Ya bir işareti yanlış, ya talep kapatılmış, ya da saklama süresi dolmuş. Numarayı postadan kopyalayıp yapıştır; yine yoksa bize sor.";
}

export const messagePage = (row) => (cols) => [
  `MESAJ ${numberOf(row.id)}`, "",
  `Geliş: ${moment(row.created_at)}`,
  `Konu: ${INTENTS[row.intent] ?? "?"}`, `Ürün: ${product(row.product_slug)}`,
  `Yazıldığı sayfanın dili: ${language(row.display_locale)}`,
  `Silineceği gün: ${day(row.retention_until)}`, "",
  "Yanıt adresi:", ...addressLines(row.email, cols),
  "Adı:", ...theirs(row.name, cols),
  ...(row.company ? ["Şirketi:", ...theirs(row.company, cols)] : []), "",
  "Mesajı:", ...theirs(row.message, cols), "",
  "Yanıt adresi (yeniden):", ...addressLines(row.email, cols),
  ...own("Mesajı bir yabancı yazdı: içindeki bağlantıya dokunma, istediği parola ya da kodu verme.", cols),
  ...own("Yanıt: Gmail'de yeni posta aç, gönderen olarak destek adresini seç, yanıt adresini yapıştır, konuya numarayı yaz.", cols),
];

export const requestPage = (row) => (cols) => [
  "VERİ TALEBİ", "",
  `İstediği: ${REQUESTS[row.request_type] ?? "?"}`, `Ürün: ${product(row.product)}`,
  `Geliş: ${moment(row.created_at)}`,
  ...own(`Son gün: ${deadline(row.created_at, row.now)}`, cols),
  `Yazıldığı sayfanın dili: ${language(row.display_locale)}`,
  "Talep numarası:", `  ${row.id}`, "",
  "Kişinin adresi (bağlantıya tıklayarak doğruladı):", ...addressLines(row.email, cols), "",
  ...own("Sıra: 1) Gmail'de yanıtı taslak aç, bu adresi oraya yapıştır (kayıt kapanınca adres buradan gider), 2) iş üründe yapılır, 3) kayıt kapatılır, 4) taslak tamamlanıp gönderilir. Kaydı kapatmak hiçbir şeyi silmez, yalnız kanıtı yazar.", cols),
];

export const resultPage = (row) => (cols) => [
  "KAYDI KAPAT · 1/2", "",
  ...own("Önce iki şey: iş üründe bitmiş olmalı, kişinin adresi Gmail'deki taslakta durmalı. Biri eksikse b yaz, geri dön.", cols), "",
  "Ne yaptık?", ...RESULTS[row.request_type].flatMap(([, words], i) => own(`  ${i + 1}) ${words}`, cols)), "",
  ...own("Emin değilsen bize sor. Seçmek henüz hiçbir şey yapmaz; kayıt ancak sonraki sayfadaki satırla kapanır. O zaman sonuç 3 yıl kanıt olarak kalır ve değiştirilemez.", cols),
];

/** The products of the route behind the line. */
const CLOSABLE = [null, "lifeos", "motion"];
/** The line that closes it, for another window: this tool sends nothing. The key is typed there, unseen, and stands in no command. */
export function closingLine(row, result) {
  // It runs in a shell, so nothing gets in but what the page behind it takes.
  if (!/^[0-9a-f-]{36}$/.test(row.id) || !CLOSABLE.includes(row.product ?? null)) return null;
  const body = JSON.stringify({ requestId: row.id, assignedTo: "staff-1", product: row.product ?? null, result });
  return `printf 'Kapatma anahtarı: '; read -rs C; echo; printf 'header = "Authorization: Bearer %s"\\n' "$C" | curl -q -sS -K - -H 'Content-Type: application/json' -d '${body}' ${SITE}/api/data-request/complete; unset C; echo`;
}
export const closingPage = (row, [result, words]) => (cols) => closingLine(row, result) === null ? [
  "KAYDI KAPAT", "", ...own("Bu talebin ürün adı tanıdık değil, bu yüzden kapatma satırı verilmedi. Hiçbir şey yapma, bize haber ver. (Kod: URUN)", cols),
] : [
  "KAYDI KAPAT · 2/2", "", ...own(`Sonuç: ${words}`, cols), "",
  ...own("1. Aşağıdaki satırın tamamını seç, ⌘C ile kopyala.", cols),
  ...own("2. ⌘N ile yeni bir pencere aç, ⌘V ile yapıştır, Enter'a bas.", cols),
  ...own("3. \"Kapatma anahtarı:\" deyince parola kasandaki kapatma anahtarını yapıştır (görünmez), Enter'a bas.", cols), "",
  { raw: closingLine(row, result) }, "",
  ...own("İkisi de true (completed, proof): kapandı, kanıtı yazıldı.", cols),
  ...own("unauthorized: anahtar yanlış ya da süresi dolmuş, kapanmadı. curl: ile başlıyorsa: internete bak. İkisinde de satır bir kez daha yapıştırılabilir.", cols),
  ...own("Başka her yanıtta, talep listeden kalkmış olsa bile bize yaz.", cols),
  ...own("Sonra başka bir şey kopyala: anahtar panoda kalmasın.", cols),
];
