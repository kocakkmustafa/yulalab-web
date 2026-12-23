import type { Locale } from "@/i18n/locales";

/**
 * WEB-073: the single source for the "Last updated" date and the "what changed in this version" summary of
 * every legal page that shows a date (Burun Farkı is out of scope on purpose: it is never touched).
 *
 * - `current` is the version the page text describes: its date is the page's "Last updated" date and its
 *   `changes` are shown in the box under it. Each change is a `{ tr, en }` pair, so scripts/verify-translations.ts
 *   requires it in all twelve secondary catalogues (messages/content-<locale>.json): the current summary exists in
 *   all fourteen languages.
 * - `archive` holds earlier versions, newest first. Decision 2026-12-04 (Yulalab Yönetim): archived summaries are
 *   written in Turkish and English only; the other twelve locales show the English text marked "English". They are
 *   stored as `[tr, en]` tuples (not `{ tr, en }` objects) precisely because they are NOT translated; that is the
 *   decision, not a way around the translation check.
 * - Dates are Türkiye local dates (UTC+3), as the site's legal pages have always been dated: a commit made at 00:10 on
 *   2026-10-30 in Türkiye is 2026-10-29 in UTC, and the date shown is 2026-10-30.
 * - Dates are the day the page text last changed in a way a reader could notice (git history of the page); a new
 *   dated version is added at the top of `current` and the old one moves to `archive` (never edited in place).
 * - The legal text itself is not changed by this file: it is a dated summary and a pointer to earlier summaries.
 */
export type LegalDocKey =
  | "privacy-lifeos"
  | "privacy-braavolabs"
  | "privacy-motion"
  | "terms"
  | "delete-lifeos"
  | "delete-motion";

export interface LegalChange {
  tr: string;
  en: string;
  /** All languages, when the change does not come from the catalogues (`legal-text.json`). */
  all?: Readonly<Record<Locale, string>>;
}

export interface LegalVersion {
  /** YYYY-MM-DD */
  date: string;
  changes: readonly LegalChange[];
  /** The page was changed by itself after the first day of `legal-text.json`, so this day is not compared with that one. */
  afterTexts?: true;
}

export interface ArchivedLegalVersion {
  /** YYYY-MM-DD */
  date: string;
  /** Each entry is `[tr, en]`; not translated into the other twelve locales (see the file comment). */
  changes: readonly (readonly [string, string])[];
}

export interface LegalDoc {
  current: LegalVersion;
  archive: readonly ArchivedLegalVersion[];
}

// LifeOS and Braavolabs privacy pages of 2026-10-30 (commit 7b786610): notices, publisher identity (postal address removed)
// and retention lists were added; the terms have their own entry below.
const NOTICES_2026_10_30: ArchivedLegalVersion = {
  date: "2026-10-30",
  changes: [
    [
      "Yasal bildirimler, yayıncı kimliği ve saklama süresi beyanları güncellendi.",
      "Legal notices, publisher identity and retention statements were updated.",
    ],
  ],
};

// The terms of 2026-10-30 (commit 7b786610, 2026-10-30 00:10 +03:00): the changes listed here are read from that commit's diff
// of src/app/[locale]/terms/page.tsx, not from its message.
const TERMS_2026_10_30: ArchivedLegalVersion = {
  date: "2026-10-30",
  changes: [
    [
      "LifeOS özel şartları (yapay zekâ kotası ve çıktıları) eklendi; sorumluluğun sınırlanması yeniden yazıldı; tüketici hakem heyeti ve tüketici mahkemesi yolu eklendi; önemli değişiklikler için yürürlükten en az 30 gün önce bildirim eklendi; çeviriler arasında fark olursa Türkçe metnin esas alınacağı yazıldı.",
      "Special terms for LifeOS (AI quota and AI output) were added; the limitation of liability was rewritten; the consumer arbitration board and consumer court route was added; notice at least 30 days before a material change takes effect was added; it was stated that the Turkish text prevails if translations differ.",
    ],
    [
      "Apple standart EULA hükmü ve abonelik yenileme ifadesi güncellendi; sağlayıcı kimliği satırı yeniden yazıldı.",
      "The Apple standard EULA clause and the subscription renewal wording were updated; the provider identity line was rewritten.",
    ],
  ],
};

/** Earlier current versions move to the archive as `[tr, en]` tuples (not translated, see the file comment). */
function archivedVersion(version: LegalVersion): ArchivedLegalVersion {
  return { date: version.date, changes: version.changes.map((change) => [change.tr, change.en] as const) };
}

const PRIVACY_MOTION_2026_12_02: LegalVersion = {
  date: "2026-12-02",
  changes: [
    {
      tr: "Motion+ yalnız onu sunan Motion uygulamalarında geçerlidir ve Ostinato'da sunulmaz.",
      en: "Motion+ applies only in Motion apps that offer it and is not offered in Ostinato.",
    },
    {
      tr: "Sağlayıcı günlükleri ve yedekler sabit 30 gün yerine ilgili sağlayıcıların kendi düzenine göre tutulur; bir yedekten geri dönülürse o tarihten sonra silinen hesapların yeniden silinmesi artık kesin bir söz olarak değil, bir hedef olarak yazıldı.",
      en: "Provider logs and backups are kept under the providers' own schedules instead of a fixed 30 days; if a backup is ever restored, deleting again the accounts deleted after that point is now stated as an aim, no longer as a certainty.",
    },
    {
      tr: "Saklama ifadesi yeniden yazıldı: destek yazışmaları 90/120 gün yerine gerektiği sürece saklanır, onaylanmamış genç hesapları 30 gün yerine onaylanana ya da silinene kadar tutulur ve veli onayı e-postası kopyaları için 30/60 günlük silme taahhüdü kaldırıldı (artık sabit bir süre yok); silinmesini support@yulalab.com adresinden isteyebilirsiniz.",
      en: "The retention wording was rewritten: support conversations are kept as long as needed instead of 90/120 days, unapproved teen accounts are kept until approved or deleted instead of 30 days, and the 30/60-day deletion commitment for parental-approval email copies was removed (there is no fixed period any more); you can ask for deletion at support@yulalab.com.",
    },
    {
      tr: "Esaslı değişiklikler artık uygulama içinde değil, bu sayfada ve uygun olduğunda hesap e-postanıza yazılarak bildirilir.",
      en: "Notice of material changes now comes on this page and, where appropriate, by email to your account address, instead of inside the app.",
    },
    {
      tr: "Hak başvuruları Türkiye'de en geç 30 gün, AB veya Birleşik Krallık'ta en geç bir ay içinde yanıtlanır.",
      en: "Rights requests are answered within 30 days in Türkiye and within one month in the EU or UK.",
    },
    {
      tr: "Hukuki sebep listesine yaş ve ülke beyanı eklendi; verilerin hizmet sağlayıcılarımız aracılığıyla Türkiye dışında işlendiğine dair bir açıklama eklendi.",
      en: "The age and country declaration was added to the legal-basis list, and a statement was added that data is processed outside Türkiye through our service providers.",
    },
  ],
};

const TERMS_2026_12_02: LegalVersion = {
  date: "2026-12-02",
  changes: [
    {
      tr: "Şirket adı metin boyunca Yula Lab olarak yazılır.",
      en: "The company name is now written Yula Lab throughout.",
    },
    {
      tr: "18 yaş altı ifadesi genişletildi: ebeveyn veya vasinin bilgisi ve onayı gerekebilir, Motion hesabı 13 yaş ve üzeri içindir ve ebeveynler taleplerini support@yulalab.com adresine iletebilir.",
      en: "The under-18 wording was expanded: a parent's or guardian's knowledge and approval may be needed, a Motion account is for ages 13 and over, and parents can send requests to support@yulalab.com.",
    },
    {
      tr: "Motion+ yalnız onu sunan Motion uygulamalarında geçerlidir ve Ostinato'da sunulmaz; çakışan Motion+ satın alımına ilişkin cümle kaldırıldı.",
      en: "Motion+ applies only in Motion apps that offer it and is not offered in Ostinato; the sentence on overlapping Motion+ purchases was removed.",
    },
  ],
};

// WEB-160 (2026-12-11): the Motion privacy version that was current until the camera sentence was removed on 2026-12-17.
const PRIVACY_MOTION_2026_12_11: LegalVersion = {
  date: "2026-12-11",
  changes: [
    {
      tr: "Metin artık uygulama sayısı vermeden Motion uygulamalarından ve ortak hesaptan söz ediyor ve öteki Motion uygulamalarının mikrofon kullanımını anlatmıyor.",
      en: "The text now refers to the Motion apps and the shared account without giving a number of apps and no longer describes the microphone use of the other Motion apps.",
    },
    {
      tr: "Mikrofon ifadesi artık isteğe bağlı “Kendi kaydımı dinle” ayarını (varsayılan kapalı), cihazda tutulan geçici ses dosyasını, ne zaman silindiğini ve hiçbir zaman yüklenmediğini anlatıyor.",
      en: "The microphone wording now describes the optional “Listen to my own recording” setting (off by default), the temporary audio file kept on your device, when it is deleted, and that it is never uploaded.",
    },
    {
      tr: "Bugün yalnız Ostinato'nun yayımlı olduğunu söylüyor.",
      en: "States that only Ostinato is published today.",
    },
  ],
};

const TERMS_2026_12_11: LegalVersion = {
  date: "2026-12-11",
  changes: [
    {
      tr: "Hesabın silinmesi artık tüm Motion uygulamalarında silinmesi olarak anlatılıyor.",
      en: "Deleting the account is now described as deleting it in all Motion apps.",
    },
  ],
};

const DELETE_MOTION_2026_12_02: LegalVersion = {
  date: "2026-12-02",
  changes: [
    {
      tr: "Silme talepleri en geç 30 gün içinde işlenir; uygulama içindeki Hesabı sil yolu hesabı anında siler.",
      en: "Deletion requests are processed within 30 days; the in-app Delete account option deletes the account immediately.",
    },
    {
      tr: "Yedekler, sağlayıcı günlükleri ve destek yazışmaları sağlayıcıların düzenine göre ya da gerektiği sürece saklanır; bir yedekten geri dönülürse o tarihten sonra silinen hesapların yeniden silinmesi artık kesin bir söz olarak değil, bir hedef olarak yazıldı; silinmesini support@yulalab.com adresinden isteyebilirsiniz.",
      en: "Backups, provider logs and support conversations are kept under the providers' schedules or as long as needed; if a backup is ever restored, deleting again the accounts deleted after that point is now stated as an aim, no longer as a certainty; you can ask for deletion at support@yulalab.com.",
    },
  ],
};

export const LEGAL_VERSIONS: Record<LegalDocKey, LegalDoc> = {
  "privacy-lifeos": {
    current: {
      date: "2026-12-02",
      changes: [
        {
          tr: "Destek yazışmaları artık sabit 90/120 günlük süre yerine, talebinizi yanıtlamak ve sonuçlandırmak için gerektiği sürece saklanır.",
          en: "Support conversations are now kept for as long as needed to answer and complete your request, instead of a fixed 90/120-day period.",
        },
      ],
    },
    archive: [NOTICES_2026_10_30],
  },
  "privacy-braavolabs": {
    current: {
      date: "2026-12-04",
      changes: [
        {
          tr: "Uygulama dışından hesap silme adımlarına ve talep yoluna bağlantı eklendi.",
          en: "Added a link to the account-deletion steps and the request path outside the app.",
        },
      ],
    },
    archive: [NOTICES_2026_10_30],
  },
  "privacy-motion": {
    // 2026-12-17 (Ostinato request of 2026-12-17, founder decision of 2026-12-16): the camera-video sentence is not
    // backed by an on-device network capture of the camera path, and the camera part is closed in this release.
    current: {
      date: "2026-12-17",
      changes: [
        {
          tr: "Kamera videosunun kaydedilmediğini ve Motion sunucusuna yüklenmediğini söyleyen cümle kaldırıldı; sayfa, bu sürümde kamera koçluğunun kapalı olduğunu ve kursların kamera izni gerektirmediğini söylemeyi sürdürüyor.",
          en: "The sentence saying camera video is not recorded or uploaded to Motion servers was removed; the page still says that camera coaching is disabled in this release and that the courses do not require camera permission.",
        },
      ],
    },
    archive: [
      archivedVersion(PRIVACY_MOTION_2026_12_11),
      archivedVersion(PRIVACY_MOTION_2026_12_02),
      {
        date: "2026-10-30",
        changes: [
          [
            "Saklama bölümüne oturum kaydı eklendi; ücretsiz dersler ifadesi şartlarla hizalandı.",
            "The session record was added to the retention section, and the free-lessons wording was aligned with the terms.",
          ],
        ],
      },
    ],
  },
  terms: {
    current: {
      date: "2026-12-15",
      changes: [
        {
          tr: "Motion uygulamalarından bugün yalnız Ostinato'nun yayımlı olduğunu söylüyor.",
          en: "States that, of the Motion apps, only Ostinato is published today.",
        },
      ],
    },
    archive: [archivedVersion(TERMS_2026_12_11), archivedVersion(TERMS_2026_12_02), TERMS_2026_10_30],
  },
  "delete-lifeos": {
    current: {
      date: "2026-09-23",
      changes: [
        {
          tr: "Hesabı kapatmadan verilerin bir bölümünün silinmesini isteme yolu eklendi.",
          en: "Added how to request deletion of part of your data without closing the account.",
        },
      ],
    },
    archive: [],
  },
  "delete-motion": {
    current: {
      date: "2026-12-11",
      changes: [
        {
          tr: "Sayfa artık uygulama sayısı vermeden Motion uygulamalarından ve ortak hesaptan söz ediyor.",
          en: "The page now refers to the Motion apps and the shared account without giving a number of apps.",
        },
        {
          tr: "Bugün yalnız Ostinato'nun yayımlı olduğunu söylüyor.",
          en: "States that only Ostinato is published today.",
        },
      ],
    },
    archive: [
      archivedVersion(DELETE_MOTION_2026_12_02),
      {
        date: "2026-10-30",
        changes: [
          [
            "Saklanan kayıtlar listesinde silme kaydı için 3 yıl eklendi; destek yazışmaları 'kapanıştan 90 gün' yerine 'son iletiden 90 gün sonra silinir, en geç 120 günde kalıcı olarak kaldırılır' oldu.",
            "In the list of kept records, 3 years was added for the deletion receipt; support conversations changed from 90 days after closing to deleted 90 days after the last message and permanently removed within 120 days at the latest.",
          ],
          [
            "Beş Motion uygulamasının mağaza adları dile göre gösterilmeye başlandı.",
            "The store names of the five Motion apps are now shown per language.",
          ],
        ],
      },
    ],
  },
};

/** The page's "Last updated" date (always the date of the current version). */
export function lastUpdated(doc: LegalDocKey): string {
  return LEGAL_VERSIONS[doc].current.date;
}
