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
          tr: "Aboneliği uygulama değil mağaza yönetir. iPhone'da Ayarlar > [Adın] > Abonelikler yolunu aç ve oradan iptal et. LifeOS hesabını silmek mağaza aboneliğini iptal etmez.",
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
          tr: "Ostinato, Yula Lab'ın müzik pratiği uygulamasıdır. Mikrofon çaldığın notaları ve alkışladığın ritimleri dinler, uygulama ne duyduğunu gösterir. Bu sürümde gitar kursu ve kulak eğitimi kursu açıktır. Akort aleti de açıktır. Ses (vokal) ve piyano kursları bu sürümde açık değildir. Her kursun sayfası, kursta kaç ders olduğunu gösterir.",
          en: "Ostinato is a music practice app by Yula Lab. The microphone listens to the notes you play and the rhythms you clap, and the app shows what it heard. In this version the guitar course and the ear training course are open. The tuner is open too. The voice and piano courses are not open in this version. Each course page shows how many lessons the course has.",
        },
      },
      {
        id: "download",
        question: { tr: "Ne zaman indirebilirim?", en: "When can I download it?" },
        answer: {
          tr: "Ostinato App Store'da sunulur. Cihazında ve ülkende sunulup sunulmadığını telefonunun mağaza sayfası gösterir.",
          en: "Ostinato is offered in the App Store. Your phone's store page shows whether it is offered for your device and country.",
        },
      },
      {
        id: "teacher",
        question: { tr: "Öğretmenin yerini tutar mı?", en: "Does it replace a teacher?" },
        answer: {
          tr: "Hayır. Ostinato bir pratik aracıdır: çaldığını dinler ve ne duyduğunu gösterir. Ders içeriğini bir müzik öğretmeni onaylamadı. Uygulama da bunu söyler: \"Dersleri dışarıdan bir uzman gözden geçirmedi.\" Bir öğretmenle yaptığın derslerin yanında kullanabilirsin.",
          en: "No. Ostinato is a practice tool: it listens to what you play and shows what it heard. No music teacher has approved the lesson content. The app says this too: \"No outside expert has reviewed the lessons.\" You can use it alongside lessons with a teacher.",
        },
      },
      {
        id: "membership",
        question: { tr: "Ne ücretsiz, ne üyelik ister?", en: "What is free, and what needs a membership?" },
        answer: {
          tr: "Gitar kursunun 1. seviyesi ve kulak eğitimi kursunun 1. seviyesi ücretsizdir. Sonraki seviyeler üyelik ister. Akort aleti ücretsizdir. Ücretsiz dersleri ve akort aletini hesapsız kullanabilirsin. Üyelik başlatmak ya da geri yüklemek için hesap gerekir. Üyelik hesabına bağlıdır, bu yüzden giriş yaptığın her cihazda geçerlidir.",
          en: "Level 1 of the guitar course and level 1 of the ear training course are free. Later levels need a membership. The tuner is free. You can use the free lessons and the tuner without an account. You need an account to start or restore a membership. The membership is tied to your account, so it works on every device where you sign in.",
        },
        membership: true,
      },
      {
        id: "restore",
        question: RESTORE,
        answer: {
          tr: "Ayarlar'ı açmak için ana ekranda \"Kurulum\"a, sonra \"Ayarlar\"a dokun.\nAyarlar'ı aç, \"Üyelik\"e dokun, sonra \"Satın almaları geri yükle\"ye dokun. Giriş yapmadıysan uygulama önce giriş yapmanı ya da hesap oluşturmanı ister. Üyeliğin olmasını istediğin hesabı kullan. Uygulama sonra satın almalarını arar ve doğrular. Üyelik görünmüyorsa \"Durumu yenile\"ye dokun. Üyeliği satın aldığın hesabı sildiysen uygulama, mağaza aboneliğini şu an giriş yaptığın hesapta kullanmak için \"Satın almaları geri yükle\"ye dokunmanı isteyebilir.",
          en: "To open Settings, tap \"Setup\" on the main screen, then \"Settings\".\nOpen Settings, tap \"Membership\", then tap \"Restore purchases\". If you are not signed in, the app first asks you to sign in or create an account. Use the account that should have the membership. The app then looks for your purchases and checks them. If the membership does not appear, tap \"Refresh status\". If you deleted the account you bought the membership with, the app may ask you to tap \"Restore purchases\" to use the store subscription with the account you are signed in to now.",
        },
        membership: true,
      },
      {
        id: "cancel",
        question: CANCEL,
        answer: {
          tr: "Abonelikleri uygulama değil mağaza yönetir. Üyelik sayfasında \"Mağazada aboneliği yönet\"e dokun. App Store'un ya da Google Play'in abonelik sayfası açılır, iptali orada yapabilirsin. Hesabını silmek mağaza aboneliğini iptal etmez. Onu mağazada ayrıca iptal et.",
          en: "The store manages subscriptions, not the app. On the membership page, tap \"Manage subscription in the store\". This opens the subscription page of the App Store or Google Play, where you can cancel. Deleting your account does not cancel a store subscription. Cancel it in the store as well.",
        },
        membership: true,
      },
      {
        id: "audio",
        question: { tr: "Sesim bir yere gönderilir mi?", en: "Is my audio sent anywhere?" },
        answer: {
          tr: "Uygulama mikrofon iznini, bir şey ilk kez ölçüldüğünde ister: kurulumda, akort aletinde ya da bir derste. Pratik yaparken mikrofon çaldığın notaları ve alkışladığın ritimleri dinler. Uygulama Ayarlar'da şunu söyler: \"Ses bu cihazda işlenir ve yüklenmez\".\n\nAyarlar'da \"Kendi kaydımı dinle\"yi açmadıkça çaldığın kaydedilmez. Bu seçenek varsayılan olarak kapalıdır. Açıkken uygulama, dinleyebilmen için bir pratik turunun en fazla üç dakikasını bu cihazda geçici ve şifresiz bir ses dosyası olarak tutar. Bir tur yarıda durur ve sonra devam edersen, uygulama yalnız devam ettikten sonra çaldığını tutar. Uygulama bu dosyayı yüklemez. Sonraki tura başladığında, bir tur hata verdiğinde ya da yarıda kaldığında, dersten çıktığında ve uygulama arka plana geçtiğinde dosyayı siler. Uygulama beklenmedik biçimde kapanırsa dosyayı bir sonraki açılışta siler.\n\nDurdurduğunda, ekrandan çıktığında, hesap değiştirdiğinde ya da uygulamayı arka plana aldığında uygulama mikrofonu kapatır. Bundan sonra telefonunun mikrofon göstergesi açık kalırsa uygulamayı kapat. Mikrofon izni olmadan da dersleri okuyabilir ve öz-kontrolleri kullanabilirsin.",
          en: "The app asks for microphone permission the first time something is measured: in setup, in the tuner or in a lesson. While you practise, the microphone listens to the notes you play and the rhythms you clap. In Settings the app says: \"Audio is processed on this device and is not uploaded\".\n\nWhat you play is not recorded unless you turn on \"Listen to my own recording\" in Settings. It is off by default. When it is on, the app keeps up to three minutes of a practice run as a temporary, unencrypted audio file on this device, so you can listen to it. If a run is interrupted and you continue it, the app keeps only what you play from then on. The app does not upload this file. It deletes the file when you start the next run, when a run fails or is abandoned, when you leave the lesson, and when the app goes to the background. If the app closes unexpectedly, it deletes the file the next time it opens.\n\nThe app closes the microphone when you stop, leave the screen, change account or move the app to the background. If your phone's microphone indicator stays on after that, close the app. Without microphone permission you can still read the lessons and use the self-checks.",
        },
        links: [{ href: "/privacy/motion", label: { tr: "Motion gizlilik bilgileri", en: "Motion privacy information" } }],
      },
      {
        id: "not-heard",
        question: { tr: "Uygulama beni duymadı", en: "The app did not hear me" },
        answer: {
          tr: "Ayarlar'ı açmak için ana ekranda \"Kurulum\"a, sonra \"Ayarlar\"a dokun.\nAyarlar'ı aç ve \"Mikrofon sağlığı\"na dokun. Mikrofon erişiminin açık olup olmadığını ve genellikle neyin işe yaradığını gösterir.\n\nMikrofon erişimi kapalıysa telefonun Ayarlar'ından izin ver.\niPhone'da Ses İzolasyonu enstrümanını süzebilir. Denetim Merkezi'nde Mikrofon Modu'nu Standart yap.\nKulaklık mikrofonu kullanılıyorsa kulaklığı çıkar ya da Bluetooth'u kapat. Telefonun kendi mikrofonu seni daha iyi duyar.\nTelefonu çaldığın yere yaklaştır ve mikrofonun üstünü bir şeyin örtmediğinden emin ol. Ses bozuluyorsa telefonu biraz uzaklaştır.\nUygulamanın kendi sesi mikrofona giriyorsa uygulama sesini kıs ya da kulaklık tak.\nOrtam gürültülüyse daha sessiz bir yere geç.\nHızlı ya da birbirine yakın notaları tek tek çal.\n\nKurulum, ses gecikmesini hoparlör, kablolu kulaklık ve Bluetooth için ayrı ölçer.",
          en: "To open Settings, tap \"Setup\" on the main screen, then \"Settings\".\nOpen Settings and tap \"Microphone health\". It shows whether microphone access is on and what usually helps.\n\nIf microphone access is off, allow it in the phone's Settings.\nOn iPhone, Voice Isolation can filter out your instrument. Set Mic Mode to Standard in Control Center.\nIf a headset microphone is in use, unplug the headset or turn off Bluetooth. The phone's own microphone hears you better.\nBring the phone closer to where you play, and make sure nothing covers the microphone. If the sound distorts, move the phone a little away.\nIf the app's own sound reaches the microphone, lower the app volume or use headphones.\nIf the room is noisy, move somewhere quieter.\nPlay fast or close notes one by one.\n\nThe setup measures the sound delay separately for the speaker, wired headphones and Bluetooth.",
        },
      },
      {
        id: "camera",
        question: { tr: "Kamera gerekli mi?", en: "Is the camera needed?" },
        answer: {
          tr: "Kamera isteğe bağlıdır; her ders kamerasız da yapılabilir. Birkaç gitar dersinde ellerin için ayna olur. Oturuş dersinde, gövden ilk oturuşuna göre eğildiğinde ipucu verebilir. Uygulama izni, böyle bir derste kamerayı başlattığında ister. Görüntü telefonunda işlenir. Oturuş dersinin kamera bölümü sonuna kadar çalışınca kısa bir özet telefonuna kaydedilir ve eşitlenmez: tarihi, süresi, kaç okuma yapıldığı ve bunların kaçında eğilme görüldüğü. Ayarlar'daki \"Kamera özetlerini sil\" bunları siler; \"Ders ilerlemesini sıfırla\" da siler. İzin vermediysen kontrol listesini işaretlemen yeterlidir; izni telefonun ayarlarından değiştirebilirsin.",
          en: "The camera is optional, and every lesson can be done without it. In a few guitar lessons it works as a mirror for your hands. In the sitting lesson it can give a hint when your upper body leans away from how you first sat. The app asks for permission when you start the camera in such a lesson. The image is processed on your phone. When the camera part of the sitting lesson runs to its end, a short summary is saved on your phone and is not synced: the date, the length, how many readings were taken and how many of them showed a lean. In Settings, \"Delete camera summaries\" removes them; \"Reset lesson progress\" removes them too. If you said no to the permission, tick the checklist instead; you can change the permission in the phone's settings.",
        },
      },
      {
        id: "tuner",
        question: { tr: "Akort aleti nedir?", en: "What is the tuner?" },
        answer: {
          tr: "Akort aleti ücretsiz bir araçtır. Ana ekranda \"Başka çalış\"ı aç ve \"Akort\"a dokun. Sonra \"İzinle başlat\"a dokun ve telleri bir an sessiz tut. Telefonun kendi mikrofonuyla dinler. Şu hazır ayarları vardır:\n\nGitar: Standart, Drop D, Yarım ses aşağı, DADGAD, Open G.\nBas: 4 telli, 5 telli.\nUkulele: Standart (yüksek Sol), Alçak Sol.\n\nÜç modu vardır. Otomatik modda herhangi bir açık teli çalarsın, akort aleti hangisi olduğunu tahmin eder. Elle modunda önce teli seçersin. Kromatik modda her sesin en yakın notasını gösterir.",
          en: "The tuner is a free tool. On the main screen, open \"Another practice\" and tap \"Tuner\". Then tap \"Start with permission\" and keep the strings silent for a moment. It listens through the phone's own microphone. It has these presets:\n\nGuitar: Standard, Drop D, Half step down, DADGAD, Open G.\nBass: 4-string, 5-string.\nUkulele: Standard (high G), Low G.\n\nIt has three modes. In Auto you play any open string and the tuner guesses which one. In Manual you pick the string first. In Chromatic it shows the nearest note of any sound.",
        },
        membership: true,
      },
      {
        id: "languages",
        question: { tr: "Ostinato hangi dillerde?", en: "Which languages does Ostinato have?" },
        answer: {
          tr: "Ostinato 14 dilde sunulur. İngilizce ve Türkçe kaynak dillerdir. Diğer on iki dilin çevirileri, ana dili o dil olan kişiler tarafından gözden geçirilmedi. Bir cümle anlaşılmazsa İngilizce metin esas alınır. Dili Ayarlar'dan değiştirebilirsin.",
          en: "Ostinato has 14 languages. English and Turkish are the source languages. The translations into the other twelve languages have not been reviewed by native speakers. If a sentence is unclear, the English text is the reference. You can change the language in Settings.",
        },
      },
      {
        id: "progress",
        question: { tr: "İlerlemem nerede tutulur? Yeni bir telefonda ne olur?", en: "Where is my progress kept? What happens on a new phone?" },
        answer: {
          tr: "Uygulama ders sonuçlarını, serini ve haftalık hedefini bu cihazdaki dosyalarda tutar. Bu sürüm onları hesabına eşitlemez. Telefonun kendi yedeğini alıyorsa bu yedekte dosyaların bir kopyası bulunabilir. Uygulama o yedeği yönetmez; uygulamada veri kaldırmak onu yedekten kaldırmaz.\n\nYeni bir telefonda ya da uygulamayı silip yeniden kurduktan sonra uygulama ilerlemeni kendiliğinden geri getirmez. Üyeliğin hesabına bağlıdır: giriş yap ve gerekirse satın almalarını geri yükle.\n\nAyarlar'daki \"İlerlemeyi kopyala\" ile ders sonuçlarını, öz-kontrollerini ve test bölümlerini metin (JSON) olarak kopyalayabilirsin. Kopyada serin ve haftalık hedefin yoktur. Bu sürüm kopyayı uygulamaya geri yükleyemez. Ayarlar'daki \"İlerlemeyi sıfırla\" ders ilerlemeni, öz-kontrollerini, geçtiğin test bölümlerini, kulak eğitimindeki zayıf noktalarını ve oturuş dersinin kamera özetlerini bu cihazdan siler. Serin ve haftalık hedefin kalır. Sıfırlama geri alınamaz.\n\nHesapsız kullanıyorsan uygulamayı çevrimdışı açıp ücretsiz derslere çalışabilirsin. Giriş yaptıysan ve uygulama son yedi gün içinde bu telefonda hesabını doğrulayabildiyse çevrimdışı da açılır. Daha uzun süre geçtiyse açılırken bağlantı ister; bağlantı yoksa \"Yeniden dene\" ve \"Misafir olarak devam et\" seçeneklerini sunar. Misafir olarak devam etmek bu telefonda hesabından çıkış yapar. O hesabın ilerlemesi telefonda kalır ve giriş yaptığında yeniden açılır. Uygulama açıkken bağlantı kesilirse dersin sürer ve hesabın açık kalır. Ücretli dersler de bir süre açık kalabilir. Ücretli derslere çevrimdışıyken güvenme. \"Misafir olarak devam et\" ilk dokunuşta işe yaramazsa bir kez daha dokun. Giriş yapmak, satın almayı geri yüklemek ve hesabı silmek bağlantı ister.",
          en: "The app keeps your lesson results, streak and weekly goal in files on this device. This version does not sync them to your account. If your phone makes its own backup, that backup may contain a copy of these files. The app does not control that backup, and removing data in the app does not remove it from a backup.\n\nOn a new phone, or after you delete and reinstall the app, the app does not bring your progress back by itself. Your membership is tied to your account: sign in and, if needed, restore your purchases.\n\nWith \"Copy progress\" in Settings you can copy your lesson results, self-checks and test parts as text (JSON). The copy does not include your streak or weekly goal. This version cannot load the copy back into the app. \"Reset progress\" in Settings removes your lesson progress, self-checks, passed test parts, ear-training weak points and the camera summaries of the sitting lesson from this device. Your streak and weekly goal stay. A reset cannot be undone.\n\nWithout an account, you can open the app and practise the free lessons offline. If you are signed in, the app also opens offline, as long as it could check your account on this phone within the last seven days. After that it needs a connection when it starts; without one it offers \"Retry\" and \"Continue as guest\". Continuing as a guest signs you out on this phone. That account's progress stays on the phone and opens again when you sign in. If the connection drops while the app is open, your lesson goes on and you stay signed in. Paid lessons can stay open for a while too. Do not count on paid lessons offline. If \"Continue as guest\" does nothing the first time, tap it again. Signing in, restoring a purchase and deleting an account need a connection.",
        },
        membership: true,
      },
      {
        id: "sign-in",
        question: { tr: "Nasıl giriş ya da çıkış yaparım?", en: "How do I sign in or sign out?" },
        answer: {
          tr: "Ayarlar'ı açmak için ana ekranda \"Kurulum\"a, sonra \"Ayarlar\"a dokun.\nAyarlar'ı aç ve \"Hesap\"a dokun. E-posta adresi ve şifreyle giriş yaparsın. Şifreni unuttuysan ya da değiştirmek istiyorsan giriş sayfasına git, e-posta adresini yaz ve \"Şifremi unuttum\"a dokun. Giriş yapmış durumdaysan önce çıkış yap. Sonra e-postadaki bağlantıyı hemen aç.\n\nDili değiştirmek için Ayarlar'ı aç ve dil ayarından seç. \"Cihaz dilini kullan\" seçeneklerden biridir.\n\nÇıkış yaparken uygulama, bu hesabın telefondaki verilerine ne yapılacağını sorar. \"Çıkış yap ve verilerimi sakla\"yı seçersen veriler aynı hesaba yeniden giriş yaptığında açılır. \"Çıkış yap ve verilerimi kaldır\"ı seçersen uygulama bu hesabın ders sonuçlarını, çalışma geçmişini, hedeflerini ve tercihlerini telefondan kaldırır ve geri getiremez. Hesabın ve üyeliğin kalır. Dil ve ses kurulumu, hesapsız yapılan çalışmalar ve diğer hesapların verileri de telefonda kalır.",
          en: "To open Settings, tap \"Setup\" on the main screen, then \"Settings\".\nOpen Settings and tap \"Account\". You sign in with an e-mail address and a password. If you forgot your password or want to change it, go to the sign-in page, enter your e-mail address and tap \"Forgot password\". If you are signed in, sign out first. Then open the link in the e-mail right away.\n\nTo change the language, open Settings and choose it under the language setting. \"Use device language\" is one of the choices.\n\nWhen you sign out, the app asks what to do with this account's data on the phone. If you choose \"Sign out and keep my data\", it opens again when you sign in to the same account. If you choose \"Sign out and remove my data\", the app removes this account's lesson results, practice history, goals and choices from the phone and cannot bring them back. Your account and your membership stay. Language and sound setup, practice done without an account and the data of other accounts also stay on the phone.",
        },
      },
      {
        id: "delete-account",
        question: DELETE,
        answer: {
          tr: "Ayarlar'ı açmak için ana ekranda \"Kurulum\"a, sonra \"Ayarlar\"a dokun.\nUygulamada Ayarlar'ı aç, \"Hesap\"a, sonra \"Yula Lab hesabını sil\"e dokun. Uygulama şu metni gösterir: \"Bu işlem Yula Lab hesabını ve bu hesabı kullanan tüm Yula Lab uygulamalarındaki erişimini siler, ardından bu uygulamadaki yerel geçmişi temizler. Mağaza aboneliğini Apple veya Google hesabından ayrıca iptal etmelisin.\" Diğer Yula Lab uygulamaları ve cihazlar, bu hesabın geçmişini bir sonraki çevrimiçi açılışlarında siler. Onaylamak için şifreni gir ve \"Hesabı sil\"e dokun.\n\nSonra uygulama bir makbuz gösterir. Makbuzda tarih, nelerin silindiği, telefonda nelerin kaldığı ve bir makbuz numarası vardır. Uygulama makbuzu saklamaz. Saklamak istersen \"Makbuzu kopyala\"ya dokun. Dil ve ses kurulumu, hesapsız yapılan çalışmalar ve diğer hesapların verileri telefonda kalır. Silinen hesap geri getirilemez.\n\nUygulamayı kullanamıyorsan gizlilik sayfası silme talebinin nasıl yapılacağını anlatır. Silmenin ne kadar sürdüğünü burada belirtmiyoruz.",
          en: "To open Settings, tap \"Setup\" on the main screen, then \"Settings\".\nIn the app, open Settings, tap \"Account\", then \"Delete Yula Lab account\". The app shows this text: \"This deletes your Yula Lab account and your access in every Yula Lab app that uses it, then erases local history in this app. Cancel any store subscription separately in your Apple or Google account.\" Other Yula Lab apps and devices remove this account's history the next time they open online. To confirm, enter your password and tap \"Delete account\".\n\nThen the app shows a receipt. It has the date, what was deleted, what stays on the phone and a receipt number. The app does not save the receipt. Tap \"Copy receipt\" if you want to keep it. Language and sound setup, practice done without an account and the data of other accounts stay on the phone. A deleted account cannot be brought back.\n\nIf you cannot use the app, the privacy page explains how to ask for deletion. We do not state here how long deletion takes.",
        },
        links: [{ href: "/privacy/motion#motion-account-deletion", label: { tr: "Motion gizlilik bilgileri", en: "Motion privacy information" } }],
        membership: true,
      },
      {
        id: "crash-reports",
        question: { tr: "Uygulama kilitlenme raporu gönderir mi?", en: "Does the app send crash reports?" },
        answer: {
          tr: "Hayır. Uygulama kilitlenme raporu ya da kullanım olayı göndermez. İçinde bir analiz aracı yoktur. Telefonun, kendi sistem ayarı üzerinden kilitlenme verisini Apple ya da Google ile paylaşabilir. Uygulama bunu yönetmez.",
          en: "No. The app does not send crash reports or usage events. It contains no analytics tool. Your phone may share crash data with Apple or Google through its own system setting. The app does not control that.",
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
