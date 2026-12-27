import type { Locale } from "@/i18n/locales";

/**
 * What a page says when its own files are missing also after one reload (src/lib/page-files.ts).
 * Written by an AI session, not read by a person of each language: docs/operations/language-reading.md.
 */
export const PAGE_FILES_TEXTS: Readonly<Record<Locale, { text: string; reload: string }>> = {
  tr: { text: "Bu sayfa tam olarak yüklenemedi.", reload: "Yeniden yükle" },
  en: { text: "This page could not be loaded completely.", reload: "Reload" },
  "es-419": { text: "Esta página no se pudo cargar por completo.", reload: "Volver a cargar" },
  "pt-BR": { text: "Não foi possível carregar esta página por completo.", reload: "Recarregar" },
  de: { text: "Diese Seite konnte nicht vollständig geladen werden.", reload: "Neu laden" },
  fr: { text: "Cette page n’a pas pu être chargée entièrement.", reload: "Recharger" },
  ja: { text: "このページを完全に読み込めませんでした。", reload: "再読み込み" },
  ar: { text: "تعذّر تحميل هذه الصفحة بالكامل.", reload: "إعادة التحميل" },
  it: { text: "Non è stato possibile caricare completamente questa pagina.", reload: "Ricarica" },
  ko: { text: "이 페이지를 완전히 불러오지 못했습니다.", reload: "다시 불러오기" },
  id: { text: "Halaman ini tidak dapat dimuat sepenuhnya.", reload: "Muat ulang" },
  pl: { text: "Nie udało się w pełni wczytać tej strony.", reload: "Wczytaj ponownie" },
  hi: { text: "यह पेज पूरी तरह लोड नहीं हो सका।", reload: "फिर से लोड करें" },
  "zh-Hans": { text: "此页面未能完整加载。", reload: "重新加载" },
};
