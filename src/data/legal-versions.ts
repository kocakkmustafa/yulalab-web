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
}

export interface LegalVersion {
  /** YYYY-MM-DD */
  date: string;
  changes: readonly LegalChange[];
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

const NOTICES_2026_10_30: ArchivedLegalVersion = {
  date: "2026-10-30",
  changes: [
    [
      "Yasal bildirimler, yayıncı kimliği ve saklama süresi beyanları güncellendi.",
      "Legal notices, publisher identity and retention statements were updated.",
    ],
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
    current: {
      date: "2026-12-02",
      changes: [
        {
          tr: "Motion+ yalnız onu sunan Motion uygulamalarında geçerlidir ve Ostinato'da sunulmaz.",
          en: "Motion+ applies only in Motion apps that offer it and is not offered in Ostinato.",
        },
        {
          tr: "Sağlayıcı günlükleri ve yedekler sabit 30 gün yerine ilgili sağlayıcıların kendi düzenine göre tutulur.",
          en: "Provider logs and backups are kept under the providers' own schedules instead of a fixed 30 days.",
        },
        {
          tr: "Destek yazışmalarının, onaylanmamış genç hesaplarının ve veli onayı e-postası kopyalarının saklanma ifadesi yeniden yazıldı; silinmesini support@yulalab.com adresinden isteyebilirsiniz.",
          en: "The retention wording for support conversations, unapproved teen accounts and parental-approval email copies was rewritten; you can ask for deletion at support@yulalab.com.",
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
    },
    archive: [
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
    },
    archive: [NOTICES_2026_10_30],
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
      date: "2026-12-02",
      changes: [
        {
          tr: "Silme talepleri en geç 30 gün içinde işlenir; uygulama içindeki Hesabı sil yolu hesabı anında siler.",
          en: "Deletion requests are processed within 30 days; the in-app Delete account option deletes the account immediately.",
        },
        {
          tr: "Yedekler, sağlayıcı günlükleri ve destek yazışmaları sağlayıcıların düzenine göre ya da gerektiği sürece saklanır; silinmesini support@yulalab.com adresinden isteyebilirsiniz.",
          en: "Backups, provider logs and support conversations are kept under the providers' schedules or as long as needed; you can ask for deletion at support@yulalab.com.",
        },
      ],
    },
    archive: [],
  },
};

/** The page's "Last updated" date (always the date of the current version). */
export function lastUpdated(doc: LegalDocKey): string {
  return LEGAL_VERSIONS[doc].current.date;
}
