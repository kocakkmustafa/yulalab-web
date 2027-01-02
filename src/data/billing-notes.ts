/**
 * Two additions to the price block of a product page: how a subscription is cancelled and refunded (the three products
 * with a price), and who bills model use with an own key (Braavolabs). Turkish word for word; other languages follow.
 *
 * Off until publication is decided. On: `true` here in a commit of its own, together with the tests that hold today's
 * pages. Way back: `false` and a new build.
 */
export const BILLING_NOTES_LIVE: boolean = false;

export const CANCEL_AND_REFUNDS = {
  title: { tr: "İptal ve iade", en: "Cancel and refunds" },
  body: {
    tr: "Abonelik, iptal etmezsen kendiliğinden yenilenir. iPhone'da Ayarlar > [Adın] > Abonelikler'den, dönem bitmeden en az 24 saat önce iptal et; dönem sonuna kadar kullanırsın. Hesabını silmek aboneliği iptal etmez. İade talebi Apple'a yapılır, kararı Apple verir.",
    en: "The subscription renews unless you cancel it. Cancel on iPhone under Settings > [Your name] > Subscriptions at least 24 hours before the period ends; you keep access until then. Deleting your account does not cancel it. Refund requests go to Apple, and Apple decides.",
  },
} as const;

export const OWN_KEY_MODEL_COST = {
  tr: "Kendi anahtarını bağladığında model kullanımını sağlayıcın ayrıca faturalar; abonelik bu bedeli kapsamaz.",
  en: "When you connect your own key, your provider bills model use separately; the subscription does not cover that cost.",
} as const;
