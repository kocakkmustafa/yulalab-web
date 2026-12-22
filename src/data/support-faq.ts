import { productShowcase, type ShowcaseQuestion } from "@/data/product-showcase";

/**
 * Help questions of the three usable products on /support (WEB-038, YL-028).
 *
 * Rules, each held by tests/support-faq.test.tsx or tests/support-faq-source.test.ts:
 * - A question is here only when its answer is proven in the published version of the product. The proof of every
 *   entry stands in docs/operations/help-questions.md under the same anchor. No proof: the question stays in that
 *   document as open and is not on the page.
 * - `id` is part of a public link (/support#<slug>-<id>). Never rename one; a new question gets a new id.
 * - Ostinato answers agree with that product's own FAQ source, sentence by sentence.
 * - Products in research have no questions here.
 * - An entry taken from a product page's own FAQ is looked up by its English question; if it is renamed or removed
 *   there, this throws at build time instead of silently dropping it.
 */
export type HelpLink = { href: string; label: { tr: string; en: string } };
export type HelpItem = ShowcaseQuestion & {
  id: string;
  links?: readonly HelpLink[];
  /** Speaks about a membership, a store subscription or what is free. Never an amount, a trial length or a refund promise. */
  membership?: true;
};
export type SupportProductFaq = { slug: string; name: string; items: readonly HelpItem[] };

function fromShowcase(slug: string, question: string): ShowcaseQuestion {
  const found = (productShowcase[slug]?.faq ?? []).find((item) => item.question.en === question);
  if (!found) throw new Error(`support FAQ: "${question}" is not in the ${slug} showcase FAQ`);
  return found;
}

const CANCEL = { tr: "Aboneliğimi nasıl iptal ederim?", en: "How do I cancel my subscription?" };
const RESTORE = { tr: "Satın alımı nasıl geri yüklerim?", en: "How do I restore a purchase?" };
const DELETE = { tr: "Hesabımı nasıl silerim?", en: "How do I delete my account?" };

export const SUPPORT_PRODUCT_FAQ: readonly SupportProductFaq[] = [
  {
    slug: "lifeos",
    name: "LifeOS",
    items: [
      { id: "account", ...fromShowcase("lifeos", "Do I need an account?"), membership: true },
      { id: "devices", ...fromShowcase("lifeos", "Which devices does it run on?") },
      { id: "health-data", ...fromShowcase("lifeos", "Does my health data leave my device?") },
      {
        id: "new-phone",
        question: { tr: "Yeni bir telefonda kayıtlarıma ne olur?", en: "What happens to my records on a new phone?" },
        answer: {
          tr: "LifeOS kayıtlarını yeni telefona kendiliğinden getirmez: onları girdiğin cihazda tutar, bu sürüm onları buluta ya da ikinci bir cihaza göndermez. \"Ben\" sekmesindeki (Ayarlar) Yedek bölümünden takip kayıtlarını, planlarını ve günlük girişlerini bir dosyaya kaydedebilirsin. Bu dosya eksiksiz bir LifeOS yedeği değildir, şifrelenmez ve bu cihazda LifeOS'un içinde kalır; uygulamayı kaldırmak onu silebilir.",
          en: "LifeOS does not bring your records to a new phone by itself: it keeps them on the device you enter them on, and this version does not send them to the cloud or to a second device. In the \"Me\" tab (Settings), under Backup, you can save your tracker entries, plans and journal entries to a file. That file is not a complete LifeOS backup, is not encrypted and stays inside LifeOS on this device; removing the app can delete it.",
        },
      },
      {
        id: "cancel",
        question: CANCEL,
        answer: {
          tr: "Aboneliği uygulama değil mağaza yönetir. iPhone'da Ayarlar > [Adınız] > Abonelikler yolunu aç ve oradan iptal et. LifeOS hesabını silmek mağaza aboneliğini iptal etmez.",
          en: "The store manages the subscription, not the app. On iPhone, open Settings > [Your name] > Subscriptions and cancel it there. Deleting your LifeOS account does not cancel a store subscription.",
        },
        membership: true,
      },
      {
        id: "restore",
        question: RESTORE,
        answer: {
          tr: "LifeOS'ta \"Ben\" sekmesini (Ayarlar) aç, \"Planlar / Yükselt\"e, sonra \"Geri Yükle\"ye dokun. Satın alırken kullandığın mağaza hesabı, uygulamada da satın alırken kullandığın LifeOS hesabı açık olmalı. Erişim, satın alma doğrulandıktan sonra görünür.",
          en: "In LifeOS, open the \"Me\" tab (Settings), tap \"Plans / Upgrade\", then \"Restore\". Be signed in to the store account you bought it with, and in the app to the LifeOS account you used for the purchase. Access appears after the purchase is verified.",
        },
        membership: true,
      },
      {
        id: "delete-account",
        question: DELETE,
        answer: {
          tr: "Uygulamanın ayarlarından ya da yulalab.com/delete-account/lifeos sayfasından. Hesabını silmek mağaza aboneliğini iptal etmez; onu mağazada ayrıca iptal et.",
          en: "From the app's settings, or at yulalab.com/delete-account/lifeos. Deleting your account does not cancel a store subscription; cancel it in the store as well.",
        },
        membership: true,
        links: [{ href: "/delete-account/lifeos", label: { tr: "LifeOS hesap ve veri silme", en: "LifeOS account and data deletion" } }] },
    ],
  },
  {
    slug: "braavolabs",
    name: "Braavolabs",
    items: [
      { id: "platforms", ...fromShowcase("braavolabs", "Which platforms is it on?") },
      {
        id: "models",
        question: { tr: "Hangi AI modelleriyle çalışır?", en: "Which AI models does it use?" },
        answer: {
          tr: "Kendi anahtarınla bağladığın sağlayıcılarla ya da yerel bir sağlayıcıyla çalışır. Yapay zekâ kullanımı plana dahil değildir; sağlayıcı maliyetleri sana aittir.",
          en: "It works with the providers you connect with your own key, or with a local provider. AI usage is not included in the plan; provider costs are yours.",
        },
      },
      {
        id: "paused",
        question: { tr: "İş akışım neden duraklatıldı?", en: "Why is my workflow paused?" },
        answer: {
          tr: "Kararını bekliyor olabilir. Uygulamada Onaylar'ı aç, bekleyen işlemi onayla ya da reddet; reddedersen iş akışı durur. Çalışma alanının kendisi duraklatıldıysa yeni bir çalıştırma başlatmadan önce onu sürdür.",
          en: "It may be waiting for your decision. Open Approvals in the app and approve or deny the pending item; if you deny it, the workflow stops. If the workspace itself is paused, resume it before you start a new run.",
        },
      },
      {
        id: "failed-step",
        question: { tr: "Bir adım hata verirse ne olur?", en: "What happens when a step fails?" },
        answer: {
          tr: "Çalıştırma başarısız olarak görünür. iPhone uygulamasında yapay zekâdan hatayı açıklamasını ve bir düzeltme önermesini isteyebilirsin. Bu yanıtı yapay zekâ üretir; uygulamadan önce kontrol et.",
          en: "The run is shown as failed. In the iPhone app you can ask AI to explain the failure and suggest a fix. That answer is AI-generated; check it before you act on it.",
        },
      },
      {
        id: "data",
        ...fromShowcase("braavolabs", "Where is my data kept?"),
        links: [{ href: "/privacy/braavolabs", label: { tr: "Braavolabs gizlilik politikası", en: "Braavolabs privacy policy" } }],
      },
      {
        id: "cancel",
        question: CANCEL,
        answer: {
          tr: "iPhone uygulamasında Ayarlar > Plan'ı aç ve \"Aboneliği yönet\"e dokun; ya da App Store aboneliklerini aç. İptal mağazanın sayfasında yapılır. Braavolabs hesabını silmek mağaza aboneliğini iptal etmez.",
          en: "In the iPhone app, open Settings > Plan and tap \"Manage subscription\", or open your App Store subscriptions. You cancel on the store's page. Deleting your Braavolabs account does not cancel a store subscription.",
        },
        membership: true,
      },
      {
        id: "restore",
        question: RESTORE,
        answer: {
          tr: "iPhone uygulamasında Ayarlar > Plan'ı aç ve \"Satın almaları geri yükle\"ye dokun.",
          en: "In the iPhone app, open Settings > Plan and tap \"Restore purchases\".",
        },
        membership: true,
      },
      {
        id: "delete-account",
        question: DELETE,
        answer: {
          tr: "iPhone uygulamasında Ayarlar > Hesabı sil'i aç, gösterilen kelimeyi yaz ve onayla. Çalışma alanının son üyesiysen çalışma alanı ve şirketleri de silinir; başka üyeler kalırsa ortak veriler, hesap ayrıntıları içerebilen etkinlik kayıtları ve mağaza abonelik kayıtları kalır. Uygulamayı kullanamıyorsan aşağıdaki sayfa silme talebinin e-postayla nasıl yapılacağını anlatır. Hesabını silmek mağaza aboneliğini iptal etmez; onu mağazada ayrıca iptal et.",
          en: "In the iPhone app, open Settings > Delete account, type the word shown and confirm. If you are the last member of the workspace, the workspace and its companies are deleted too; if other members remain, the shared data, activity logs that may include account details, and store subscription records stay. If you cannot use the app, the page below explains how to ask for deletion by email. Deleting your account does not cancel a store subscription; cancel it in the store as well.",
        },
        membership: true,
        links: [{ href: "https://www.braavolabs.com/legal/account-deletion", label: { tr: "Braavolabs hesabını silme", en: "Delete your Braavolabs account" } }],
      },
    ],
  },
  {
    slug: "ostinato",
    name: "Ostinato",
    items: [
      {
        id: "courses",
        question: { tr: "Ostinato nedir, hangi çalgılar ve kurslar açık?", en: "What is Ostinato, and which instruments and courses are open?" },
        answer: {
          tr: "Ostinato, Yula Lab'ın müzik pratiği uygulamasıdır. Mikrofon çaldığın notaları ve alkışladığın ritimleri dinler, ne duyduğunu gösterir. Bu sürümde gitar kursu ve kulak eğitimi kursu açıktır, akort aleti de kullanılabilir. Ses (vokal) ve piyano kursları bu sürümde açık değildir.",
          en: "Ostinato is a music practice app by Yula Lab. The microphone listens to the notes you play and the rhythms you clap and shows what it heard. In this version the guitar course and the ear training course are open, and the tuner is available. The voice and piano courses are not open in this version.",
        },
      },
      { id: "download", ...fromShowcase("ostinato", "When can I download it?") },
      { id: "teacher", ...fromShowcase("ostinato", "Does it replace a teacher?") },
      {
        id: "membership",
        question: { tr: "Ne ücretsiz, ne üyelik ister?", en: "What is free, and what needs a membership?" },
        answer: {
          tr: "Gitar kursunda ve kulak eğitimi kursunda 1. seviye ücretsizdir. Sonraki seviyeler üyelik ister. Akort aleti ücretsizdir. Ücretsiz dersleri hesapsız kullanabilirsin. Üyelik başlatmak ya da geri yüklemek için hesap gerekir. Üyelik hesabına bağlıdır, bu yüzden giriş yaptığın her cihazda geçerlidir.",
          en: "In the guitar course and the ear training course, level 1 is free. Later levels need a membership. The tuner is free. You can use the free lessons without an account. An account is needed to start a membership or to restore one. A membership belongs to your account, so it is valid on every device where you sign in.",
        },
        membership: true,
      },
      {
        id: "restore",
        question: RESTORE,
        answer: {
          tr: "Ayarlar'da \"Üyelik\"i aç ve \"Satın almaları geri yükle\"ye dokun. Önce üyeliğin olmasını istediğin hesapla giriş yap: geri yüklemeden önce giriş yapmanı ya da hesap oluşturmanı ister.",
          en: "In Settings, open \"Membership\" and tap \"Restore purchases\". Sign in first with the account you want the membership on: the app asks you to sign in or create an account before it restores.",
        },
        membership: true,
      },
      {
        id: "cancel",
        question: CANCEL,
        answer: {
          tr: "Abonelikleri uygulama değil mağaza yönetir. Ayarlar'da \"Üyelik\"i aç ve \"Mağazada aboneliği yönet\"e dokun. İptal mağazanın sayfasında yapılır. Hesabını silmek mağaza aboneliğini iptal etmez; onu mağazada ayrıca iptal et.",
          en: "Subscriptions are managed by the store, not by the app. In Settings, open \"Membership\" and tap \"Manage subscription in the store\". You cancel on the store's page. Deleting your account does not cancel a store subscription; cancel it in the store as well.",
        },
        membership: true,
      },
      { id: "audio", ...fromShowcase("ostinato", "Is my audio sent anywhere?"), links: [{ href: "/privacy/motion", label: { tr: "Motion gizlilik bilgileri", en: "Motion privacy information" } }] },
      {
        id: "not-heard",
        question: { tr: "Uygulama beni duymadı", en: "The app did not hear me" },
        answer: {
          tr: "Mikrofonu kontrol et: erişim kapalıysa telefonun Ayarlar'ından izin ver; Ses Yalıtımı enstrümanını süzüyorsa Denetim Merkezi'nde Mikrofon Modu'nu Standart yap (iPhone); kulaklık mikrofonu kullanılıyorsa kulaklığı çıkar ya da Bluetooth'u kapat, çünkü telefonun kendi mikrofonu seni daha iyi duyar; telefonu çaldığın yere yaklaştır; ortam gürültülüyse daha sessiz bir yere geç.",
          en: "Check the microphone: if access is off, allow it in the phone's Settings; if Voice Isolation filters your instrument, set Mic Mode to Standard in Control Center (iPhone); if a headset microphone is in use, unplug the headset or turn off Bluetooth, because the phone's own microphone hears you better; bring the phone closer to where you play; move somewhere quieter if the room is noisy.",
        },
      },
      {
        id: "camera",
        question: { tr: "Kamera gerekli mi?", en: "Is the camera needed?" },
        answer: {
          tr: "Hayır. Gitar kursu kamera olmadan çalışır. Bu sürümde canlı kamera pratiği kapalıdır.",
          en: "No. The guitar course works without a camera. Live camera practice is closed in this version.",
        },
      },
      {
        id: "tuner",
        question: { tr: "Akort aleti nedir?", en: "What is the tuner?" },
        answer: {
          tr: "Akort aleti ana ekrandaki ücretsiz bir araçtır. Gitar, bas ve ukulele ayarları vardır ve mikrofonla dinler: Otomatik modda açık bir teli çalarsın ve hangisi olduğunu tahmin eder, Elle modda teli sen seçersin, Kromatik modda herhangi bir sesin en yakın notasını gösterir.",
          en: "The tuner is a free tool on the home screen. It has guitar, bass and ukulele presets and listens through the microphone: in Auto mode you play an open string and it guesses which one, in Manual mode you pick the string, and in Chromatic mode it shows the nearest note of any sound.",
        },
        membership: true,
      },
      {
        id: "languages",
        question: { tr: "Ostinato hangi dillerde?", en: "Which languages does Ostinato have?" },
        answer: {
          tr: "Ostinato 14 dilde sunulur. Dili Ayarlar'dan değiştirebilirsin.",
          en: "Ostinato has 14 languages. You can change the language in Settings.",
        },
      },
      {
        id: "progress",
        question: { tr: "İlerlemem nerede tutulur? Yeni bir telefonda ne olur?", en: "Where is my progress kept? What happens on a new phone?" },
        answer: {
          tr: "Ders sonuçların, serin ve haftalık hedefin bu cihazdaki dosyalarda tutulur. Bu sürüm onları hesaba eşitlemez. Yeni bir telefonda ya da uygulamayı silip yeniden kurduktan sonra uygulama bu ilerlemeyi kendiliğinden geri getirmez. Üyeliğin hesabına bağlıdır; giriş yapıp satın alımları geri yüklemek üyeliği geri getirir, ders ilerlemesi buna dahil değildir.",
          en: "Your lesson results, streak and weekly goal are kept in files on this device. This version does not sync them to an account. On a new phone, or after you delete and reinstall the app, the app does not bring that progress back by itself. Your membership is tied to your account, so signing in and restoring purchases brings the membership back; the lesson progress is not part of it.",
        },
        membership: true,
      },
      {
        id: "sign-in",
        question: { tr: "Nasıl giriş ya da çıkış yaparım?", en: "How do I sign in or sign out?" },
        answer: {
          tr: "Giriş e-posta adresi ve parola iledir. Kayıt, parola sıfırlama ve e-postayı yeniden gönderme aynı e-postayı kullanır. Giriş ya da çıkış yapmak için Ayarlar'ı, sonra hesap düğmesini aç.",
          en: "Sign-in is with an e-mail address and a password. Sign-up, password reset and sending the e-mail again use the same e-mail. To sign in or sign out, open Settings, then the account button.",
        },
      },
      {
        id: "delete-account",
        question: DELETE,
        answer: {
          tr: "Uygulamada: Ayarlar, hesap, \"Motion hesabını sil\". Ortak hesabın ve beş uygulamadaki üyelik hakların silinir. Ardından bu uygulamadaki yerel geçmiş temizlenir. Mağaza aboneliğini Apple veya Google hesabından ayrıca iptal etmelisin. Uygulamayı kullanamıyorsan gizlilik sayfasının silme bölümü silme talebinin nasıl yapılacağını anlatır.",
          en: "In the app: Settings, account, \"Delete Motion account\". This deletes your shared account and access in all five apps, then erases local history in this app. Cancel any store subscription separately in your Apple or Google account. If you cannot use the app, the deletion section of the privacy page explains how to ask for deletion.",
        },
        links: [{ href: "/privacy/motion#motion-account-deletion", label: { tr: "Motion gizlilik bilgileri", en: "Motion privacy information" } }],
        membership: true,
      },
      {
        id: "crash-reports",
        question: { tr: "Uygulama kilitlenme raporu gönderir mi?", en: "Does the app send crash reports?" },
        answer: {
          tr: "Hayır. Uygulama kilitlenme raporu göndermez. Uygulamaya yerleşik bir analiz aracı yoktur.",
          en: "No. The app sends no crash reports. No analytics tool is built into the app.",
        },
      },
    ],
  },
];

export const supportProductFaq = (): readonly SupportProductFaq[] => SUPPORT_PRODUCT_FAQ;

/** The one place that builds a question's public anchor. */
export const helpAnchor = (slug: string, id: string) => `${slug}-${id}`;

/** The help address of a product: its own section when it has questions, otherwise the page itself. */
export function supportHref(slug: string, supportUrl: string): string {
  const known = SUPPORT_PRODUCT_FAQ.some((product) => product.slug === slug);
  return known && supportUrl === "/support" ? `${supportUrl}#${slug}` : supportUrl;
}
