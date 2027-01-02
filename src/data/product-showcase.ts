/**
 * Finished-product showcase for each product page (founder decision K3,
 * 2026-10-31): the page introduces the product we are building, and every
 * capability that is not in the shipped app today carries `roadmap: true`,
 * rendered as an "On the roadmap" label. Today's facts (courses, free
 * lessons, camera and audio scope) stay in the page's "in the app" section
 * and in the legal pages; nothing here may contradict them. A capability
 * that the privacy pages currently rule out (camera coaching, AI parsing,
 * mentor memory, local-only processing) is always marked roadmap.
 *
 * Source drafts: scratch/2026-10-31-rakip-analizi/yulalab/_icerik-denetimi.tr.md §4,
 * contradiction list §5.3. Secondary locales come from messages/content-*.json.
 */
type Copy = { tr: string; en: string };

/** `roadmap`: not in the product yet. `soon`: built, not published yet. */
export type ShowcaseFeature = { title: Copy; body: Copy; roadmap?: true; soon?: true };
export type ShowcaseQuestion = { question: Copy; answer: Copy };
export type CompanyRole = { name: Copy; reports?: CompanyRole[] };
export type ShowcaseCompany = { title: Copy; body: Copy; roadmap?: true; head: CompanyRole };
/**
 * Founder decision K6 (2026-10-31). Store apps share one price: TRY in the
 * Turkish locale, USD in every other. Amounts are in major units and are
 * formatted per locale by src/lib/locale-format.ts.
 */
export type ShowcasePrice = {
  plan?: string;
  monthly: { TRY?: number; USD: number };
  yearly?: { TRY?: number; USD: number };
  /** Store subscription: the price shown in the App Store / Google Play applies. */
  store: boolean;
  /** Said under the price instead of the shared store note. */
  note?: Copy;
};

const STORE_APP_PRICE: ShowcasePrice = {
  monthly: { TRY: 299.99, USD: 11.99 },
  yearly: { TRY: 1499.99, USD: 69.99 },
  store: true,
};

export type ProductShowcase = {
  features: ShowcaseFeature[];
  faq: ShowcaseQuestion[];
  price?: ShowcasePrice;
  /** Braavolabs' "Company": a ready-made agent org (founder naming, 2026-10-31). */
  company?: ShowcaseCompany;
};

export const SHOWCASE_LABELS = {
  features: { tr: "Özellikler", en: "Features" },
  roadmap: { tr: "Yol haritasında", en: "On the roadmap" },
  soon: { tr: "Yakında", en: "Coming soon" },
  faq: { tr: "Sık sorulanlar", en: "Questions" },
  pricing: { tr: "Fiyat", en: "Pricing" },
  perMonth: { tr: "aylık", en: "per month" },
  perYear: { tr: "yıllık", en: "per year" },
  storePriceNote: {
    tr: "Fiyatlar ülkeye göre değişebilir; App Store'da ya da, uygulama orada sunuluyorsa, Google Play'de gösterilen fiyat geçerlidir.",
    en: "Prices can vary by country; the price shown in the App Store or, where an app is offered there, Google Play applies.",
  },
} as const satisfies Record<string, Copy>;

/** Ostinato only: what the published app does today (free lessons need no account; the account is for the subscription; progress stays on the device). */
const OSTINATO_ACCOUNT: ShowcaseQuestion = {
  question: { tr: "Hesap açmam gerekir mi?", en: "Do I need an account?" },
  answer: {
    tr: "Hayır. Ücretsiz dersler hesapsız açılır. Hesap, abonelik başlatmak ya da aboneliğini geri yüklemek için gerekir; ders ilerlemen bu cihazda kalır.",
    en: "No. Free lessons open without an account. You need one to subscribe or to restore a subscription; your lesson progress stays on this device.",
  },
};

export const productShowcase: Record<string, ProductShowcase> = {
  lifeos: {
    price: STORE_APP_PRICE,
    features: [
      {
        title: { tr: "Anlat, kaydolsun.", en: "Say it, and it's logged." },
        body: {
          tr: "Gününü konuşarak ya da yazarak anlatırsın; LifeOS anlattığını ilgili alanlara kayıt olarak önerir, sen onaylarsın.",
          en: "Describe your day by voice or text; LifeOS suggests entries for each area and you confirm them.",
        },
        roadmap: true,
      },
      {
        title: { tr: "Alanlar arası bağlantılar.", en: "Connections across areas." },
        body: {
          tr: "Uyku, ruh hâli, harcama ve hareketin birlikte nasıl değiştiğini gösterir; bir ilişkiyi neden-sonuç gibi sunmaz.",
          en: "See how sleep, mood, spending and movement change together, without presenting a pattern as cause and effect.",
        },
      },
      {
        title: { tr: "Seni tanıyan bir mentör.", en: "A mentor that knows you." },
        body: {
          tr: "Kayıtlarına bakarak hatırlatan ve yönlendiren kişisel bir rehber. Sağlık ya da finans uzmanının yerini tutmaz.",
          en: "A personal guide that reminds and nudges based on your records. It does not replace a health or financial professional.",
        },
        roadmap: true,
      },
      {
        title: { tr: "Beş alan, tek görünüm.", en: "Five areas, one view." },
        body: {
          tr: "Sağlık, finans, varlıklar, eğitim ve yaşam kayıtların dağınık uygulamalar yerine tek bir sakin görünümde.",
          en: "Health, finance, assets, education and life records in one calm view instead of scattered apps.",
        },
      },
      {
        title: { tr: "Önce cihazın.", en: "Your device first." },
        body: {
          tr: "Kayıtların cihazında tutulur. Apple Health ve Health Connect verisi izninle okunur ve cihazda işlenir.",
          en: "Your records are kept on your device. Apple Health and Health Connect data is read with your permission and processed on the device.",
        },
      },
      {
        title: { tr: "Hesapsız başla.", en: "Start without an account." },
        body: {
          tr: "Uygulamayı ücretsiz indir ve hesap açmadan kayıt tutmaya başla.",
          en: "Download the app for free and start keeping records without creating an account.",
        },
      },
    ],
    faq: [
      {
        question: { tr: "Hesap gerekir mi?", en: "Do I need an account?" },
        answer: {
          tr: "Hayır. Kayıtlarını hesapsız tutabilirsin; hesap yalnız abonelik özellikleri için gerekir.",
          en: "No. You can keep records without an account; an account is only needed for subscription features.",
        },
      },
      {
        question: { tr: "Sağlık verilerim sunucuya gider mi?", en: "Does my health data leave my device?" },
        answer: {
          tr: "Apple Health ve Health Connect verisi cihazında işlenir ve sunucularımıza gönderilmez. Ayrıntılar LifeOS gizlilik politikasında.",
          en: "Apple Health and Health Connect data is processed on your device and is not sent to our servers. Details are in the LifeOS privacy policy.",
        },
      },
      {
        question: { tr: "Hangi cihazlarda var?", en: "Which devices does it run on?" },
        answer: {
          tr: "Bugün iPhone'da App Store'da. Android sürümü yakında Google Play'de.",
          en: "Today on iPhone, from the App Store. The Android version is coming soon to Google Play.",
        },
      },
      {
        question: { tr: "Hesabımı nasıl silerim?", en: "How do I delete my account?" },
        answer: {
          tr: "Uygulamanın ayarlarından ya da yulalab.com/delete-account/lifeos sayfasından.",
          en: "From the app's settings, or at yulalab.com/delete-account/lifeos.",
        },
      },
    ],
  },
  braavolabs: {
    price: {
      plan: "Individual",
      monthly: { USD: 19.99 },
      store: false,
      note: {
        tr: "App Store aboneliğinin fiyatıdır; ülkeye göre değişebilir.",
        en: "This is the price of the App Store subscription; it can vary by country.",
      },
    },
    features: [
      {
        title: { tr: "Çoklu model sohbet.", en: "Multi-model chat." },
        body: {
          tr: "Aynı soruyu birden çok modele sor ve yanıtları karşılaştır. İstersen yerel modelle çevrimdışı ya da kendi anahtarınla doğrudan sağlayıcıya çalış.",
          en: "Ask several models the same question and compare the answers. Work offline with a local model, or straight to a provider with your own key.",
        },
      },
      {
        title: { tr: "Zamanlanmış görevler.", en: "Scheduled tasks." },
        body: {
          tr: "\"Her sabah rakip fiyatlarını kontrol et\" gibi işleri sıklığını seçerek ajana devret.",
          en: "Hand recurring work such as \"check competitor prices every morning\" to an agent and choose how often it runs.",
        },
      },
      {
        title: { tr: "Terminal.", en: "Terminal." },
        body: {
          tr: "Komut satırı aracı Mac'te kendi API anahtarınla çalışır.",
          en: "The command-line tool works on a Mac with your own API key.",
        },
      },
      {
        title: { tr: "Masaüstü.", en: "Desktop." },
        body: { tr: "macOS ve Windows uygulaması.", en: "Apps for macOS and Windows." },
        // Drop the label once a desktop download is shown to be open to customers.
        roadmap: true,
      },
      {
        title: { tr: "Kodlama ajanı.", en: "A coding agent." },
        body: {
          tr: "Proje klasöründe kod okuyan, yazan ve komut çalıştıran bir ajan; komut satırı aracıyla Mac'te çalışır.",
          en: "An agent that reads and writes code and runs commands in your project folder; it works on a Mac through the command-line tool.",
        },
      },
      {
        title: { tr: "Yapı taşlarından otomasyon.", en: "Automations from building blocks." },
        body: {
          tr: "Hazır şablonlar yerine her biri tek iş yapan yapı taşları; akış, onları nasıl dizdiğinden doğar ve okunur kalır.",
          en: "Building blocks that each do one job instead of canned templates; the flow comes from how you arrange them and stays readable.",
        },
      },
      {
        title: { tr: "Görünür maliyet, web'den ve iOS uygulamasından yönetim.", en: "Visible costs, managed from the web and the iOS app." },
        body: {
          tr: "Bilinen bulut sağlayıcılarında her çalıştırmanın tahmini maliyetini görürsün. iOS uygulamasından izler ve yönetirsin.",
          en: "With known cloud providers you see the estimated cost of each run. Follow and manage it from the iOS app.",
        },
      },
    ],
    faq: [
      {
        // WEB-035: iPhone 1.2.0 release text from the Braavolabs tree (Ürün.md Bölüm E). Features
        // were not tried on a device by us, so nothing here says "tested"; iPhone only (Android is in closed testing).
        question: { tr: "Braavolabs 1.2.0'da (iPhone) ne yeni?", en: "What is new in Braavolabs 1.2.0 on iPhone?" },
        answer: {
          tr: "Braavolabs 1.2.0 (iPhone): sade, göz yormayan sıcak grafit koyu ve açık tema; sohbeti sesle yazma ve yanıtı sesle dinleme; bekleyen bir işlemi onaylamadan önce riskini ve ayrıntısını görme, sonrasında makbuzunu alma; Ayarlar'da bulutta çalışan işleri tek dokunuşla durduran acil durdurma (bilgisayarındaki oturumları durdurmaz); bilgisayarında Braavo çalışıyorsa şirket panelini (ajanlar, model, durum, rutinler) telefondan görme ve bir ajanı duraklatıp sürdürme. Hesabını silmek için: https://braavolabs.com/legal/account-deletion",
          en: "Braavolabs 1.2.0 (iPhone): a calm warm-graphite dark and light theme; dictating your message and listening to the reply; seeing the risk and details of a pending action before you approve it, and getting a receipt afterwards; an emergency stop in Settings that stops cloud runs with one tap (it does not stop sessions on your computer); and, with Braavo running on your computer, viewing its company panel (agents, models, status, routines) from your phone and pausing or resuming an agent. To delete your account: https://braavolabs.com/legal/account-deletion",
        },
      },
      {
        question: { tr: "Hangi AI modelleriyle çalışır?", en: "Which AI models does it use?" },
        answer: {
          tr: "Kendi anahtarlarınla bağladığın sağlayıcılarla; sağlayıcı her adım için ayrı seçilir.",
          en: "The providers you connect with your own keys; the provider can be chosen for each step.",
        },
      },
      {
        question: { tr: "Hangi platformlarda var?", en: "Which platforms is it on?" },
        answer: {
          tr: "Bugün web'de, iOS'ta ve komut satırında (Mac). Masaüstü ve Android yakında.",
          en: "Today on the web, iOS and the command line (Mac). Desktop and Android are coming soon.",
        },
      },
      {
        question: { tr: "Verilerim nerede tutulur?", en: "Where is my data kept?" },
        answer: {
          tr: "Hangi verinin nerede işlendiği Braavolabs gizlilik politikasında yazılı.",
          en: "The Braavolabs privacy policy sets out what data is processed where.",
        },
      },
    ],
    company: {
      title: { tr: "Şirket", en: "Company" },
      body: {
        tr: "Bilgisayarında çalışan, hazır ajanlardan oluşan bir AI şirketi. Org şeması ve her ajanın modeli, eforu ve durumu tek panelde görünür. Mac'te komut satırı aracıyla kurulur; kendi API anahtarın ya da yerel bir model gerekir.",
        en: "An AI company of ready-made agents running on your computer. The org chart and each agent's model, effort and status sit in one panel. It is set up on a Mac with the command-line tool; you need your own API key or a local model.",
      },
      head: {
        name: { tr: "Genel Müdür", en: "General Manager" },
        reports: [
          { name: { tr: "Pazar Analisti", en: "Market Analyst" } },
          {
            name: { tr: "İçerik ve Sosyal Medya Sorumlusu", en: "Content and Social Media Lead" },
            reports: [{ name: { tr: "Müşteri Sesi Analisti", en: "Customer Voice Analyst" } }],
          },
          { name: { tr: "Finans Takipçisi", en: "Finance Tracker" } },
          {
            name: { tr: "Teknik Lider", en: "Tech Lead" },
            reports: [{ name: { tr: "Sürüm ve Bağımlılık Takipçisi", en: "Release and Dependency Tracker" } }],
          },
        ],
      },
    },
  },
  ostinato: {
    price: STORE_APP_PRICE,
    features: [
      {
        title: { tr: "Dürüst nota geri bildirimi.", en: "Honest note feedback." },
        body: {
          tr: "Her nota için üç sonuç: doğru, farklı nota ya da duyamadım. Emin olamadığında tahmin etmez. Sonuç ekranı doğruluğu ve hata haritasını gösterir; geçtiğinde sıradaki ders açılır.",
          en: "Three outcomes for every note: correct, a different note, or couldn't hear. When it isn't sure, it doesn't guess. The result screen shows your accuracy and where the mistakes were; pass, and the next lesson opens.",
        },
      },
      {
        title: { tr: "Metronom, akan tab ve döngü.", en: "Metronome, moving tab and loops." },
        body: {
          tr: "Akan tab şeridiyle çal. Tempoyu %40 ile %120 arasında ayarla, zor yeri döngüye al ya da uygulama seni beklesin.",
          en: "Play along a moving tab strip. Set the tempo from 40% to 120%, loop the hard part, or let the app wait for you.",
        },
      },
      {
        title: { tr: "Kurulum sihirbazı.", en: "A setup wizard." },
        body: {
          tr: "Dört kısa adım: yerleşim, oda sessizliği, gecikme ölçümü ve akort. Gecikme hoparlör, kablolu kulaklık ve Bluetooth için ayrı ölçülür ve cihazında saklanır.",
          en: "Four short steps: placement, room quiet, latency and tuning. Latency is measured separately for the speaker, wired headphones and Bluetooth, and stored on your device.",
        },
      },
      {
        title: { tr: "Dahili akort aleti.", en: "A built-in tuner." },
        body: {
          tr: "İbre ve cent göstergesiyle otomatik, elle ve kromatik akort. Emin olamadığında sayı uydurmaz, tekrar çalmanı ister.",
          en: "Automatic, manual and chromatic tuning with a needle and a cent readout. When it isn't sure, it asks you to play again instead of guessing a number.",
        },
      },
      {
        title: { tr: "Akort listesi.", en: "Alternate tunings." },
        body: {
          tr: "Gitarda standart, Drop D, yarım ses aşağı, DADGAD ve Open G; 4 ve 5 telli bas; yüksek ve alçak Sol ukulele.",
          en: "Standard, Drop D, half step down, DADGAD and Open G for guitar; 4- and 5-string bass; high-G and low-G ukulele.",
        },
      },
      {
        title: { tr: "Seri ve haftalık hedef.", en: "Streaks and a weekly goal." },
        body: {
          tr: "Haftalık pratik hedefini koy ve serini sürdür; zor bir hafta için dondurma hakların var. Uygulama dışında çaldığın günleri de işaretleyebilirsin.",
          en: "Set a weekly practice goal and keep your streak going, with freezes for a hard week. You can also mark days you played outside the app.",
        },
      },
      {
        title: { tr: "Yazılı dersler, ücretsiz başlangıç.", en: "Written lessons, a free start." },
        body: {
          tr: "Gitarın ilk 39 dersi ücretsiz, hesap gerekmez. İlk modülden sonrası, mikrofonla ölçülen ders geçilince açılır.",
          en: "The first 39 guitar lessons are free, with no account. What comes after the first module opens once you pass a lesson measured with the microphone.",
        },
      },
      {
        title: { tr: "Mikrofon ve kendi kaydın.", en: "The microphone and your own recording." },
        body: {
          tr: "Mikrofonu sen başlatırsın. Uygulamanın kendi metni sesin cihazında işlendiğini ve yüklenmediğini söyler. Kendi kaydını dinlemeyi açarsan (varsayılan kapalı) cihazında geçici bir ses dosyası (WAV) tutulur; uygulamanın kendi metni bu dosyanın yüklenmediğini söyler. Nota değerlendirildikten sonra durdurduğun turun kaydını dinleyebilirsin; yeni tur başlayınca ya da dersten çıkınca silinir.",
          en: "You start the microphone yourself. The app's own text says audio is processed on your device and is not uploaded. If you turn on listening to your own recording (off by default), a temporary audio file (WAV) is kept on your device; the app's own text says it is not uploaded. Once a note has been assessed, you can listen to the recording of a run you stop; it is deleted when a new run starts or when you leave the lesson.",
        },
      },
    ],
    faq: [
      {
        question: { tr: "Öğretmenin yerini tutar mı?", en: "Does it replace a teacher?" },
        answer: {
          tr: "Hayır. Ostinato düzenli pratiğine eşlik eder; bir öğretmenle çalışmayı tamamlar. Ders içeriği uzman incelemesi bekliyor; henüz bir müzik öğretmeni onaylamış değil.",
          en: "No. Ostinato accompanies your regular practice and complements working with a teacher. Lesson content is awaiting expert review; no music teacher has signed it off yet.",
        },
      },
      OSTINATO_ACCOUNT,
      {
        question: { tr: "Sesim bir yere gönderilir mi?", en: "Is my audio sent anywhere?" },
        answer: {
          tr: "Uygulamanın kendi metni sesin cihazında işlendiğini ve yüklenmediğini söyler. Kendi kaydını dinlemeyi açarsan (varsayılan kapalı) cihazında geçici bir ses dosyası (WAV) tutulur; uygulamanın kendi metni bu dosyanın yüklenmediğini söyler. Nota değerlendirildikten sonra durdurduğun turun kaydını dinleyebilirsin; yeni tur başlayınca ya da dersten çıkınca silinir. Ayrıntılar Motion gizlilik politikasında.",
          en: "The app's own text says audio is processed on your device and is not uploaded. If you turn on listening to your own recording (off by default), a temporary audio file (WAV) is kept on your device; the app's own text says it is not uploaded. Once a note has been assessed, you can listen to the recording of a run you stop; it is deleted when a new run starts or when you leave the lesson. Details are in the Motion privacy policy.",
        },
      },
      {
        question: { tr: "Ne zaman indirebilirim?", en: "When can I download it?" },
        answer: {
          tr: "Ostinato App Store'da.",
          en: "Ostinato is on the App Store.",
        },
      },
    ],
  },
  // Research products (founder decision 5, 2026-12-22): no features, FAQ or
  // price. Nothing here may promise a store, trial, price or lesson count.
  jablab: { features: [], faq: [] },
  gravita: { features: [], faq: [] },
  lissom: { features: [], faq: [] },
  choreia: { features: [], faq: [] },
};
