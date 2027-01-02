import { createPublicKey, type KeyObject } from "node:crypto";
import { MAIL_PROVIDER } from "@/data/mail-provider-switch";
import { isLocale } from "@/i18n/locales";
import { formatDate } from "@/lib/locale-format";
import { DATA_REQUEST_PRODUCTS, type DataRequestProduct, type DataRequestType, isDataRequestProduct } from "@/server/data-requests";

/**
 * The note to the person on our side who handles a verified data request (YL-063, docs/operations/staff-notice.md):
 * the switch, who gets it, its words, and the key for the provider's signed proof that it arrived.
 *
 * Off by default, and there is no address in the code: switched on without one it is refused as a whole. The note names
 * the request by its number and never the person: no address, nothing they wrote.
 */
export const STAFF_NOTICE_ENV = Object.freeze({
  enabled: "STAFF_NOTICE_ENABLED",
  /** For a request without a product, and for a product without its own address. Required. */
  fallback: "STAFF_NOTICE_TO",
  lifeos: "STAFF_NOTICE_TO_LIFEOS",
  motion: "STAFF_NOTICE_TO_MOTION",
  /** The provider's public key for signed events. Without it "accepted by the provider" is all we know. */
  eventsKey: "MAIL_EVENTS_PUBLIC_KEY",
} as const);

export type StaffNoticeSetup =
  | Readonly<{ state: "off" }>
  /** `problems`: names of variables, never their values. */
  | Readonly<{ state: "refused"; problems: readonly string[] }>
  | Readonly<{
      state: "ready";
      to: (product: DataRequestProduct | null) => string;
      /** Set: only the provider's own word "delivered" ends a note. Never with Google: it reports no delivery. */
      eventsKey: KeyObject | null;
    }>;

/** One plain address. No name, no list, nothing a mail header could read as more than that. */
const ADDRESS = /^[A-Za-z0-9._+-]{1,64}@(?:[A-Za-z0-9-]{1,63}\.)+[A-Za-z]{2,63}$/;

function readEventsKey(value: string): KeyObject | null {
  try {
    const key = createPublicKey({ key: Buffer.from(value, "base64"), format: "der", type: "spki" });
    return key.asymmetricKeyType === "ec" ? key : null;
  } catch {
    return null;
  }
}

export function staffNotice(env: Readonly<Record<string, string | undefined>> = process.env): StaffNoticeSetup {
  const E = STAFF_NOTICE_ENV;
  const enabled = env[E.enabled] ?? "";
  if (enabled === "" || enabled === "0") return { state: "off" };
  const problems: string[] = [];
  if (enabled !== "1") problems.push(`INVALID_${E.enabled}`);
  if (!env[E.fallback]) problems.push(E.fallback);
  // A wrong address of one product is not quietly replaced by the common one: nobody would notice.
  for (const name of [E.fallback, ...DATA_REQUEST_PRODUCTS.map((product) => E[product])]) {
    const value = env[name];
    if (value && !ADDRESS.test(value)) problems.push(`INVALID_${name}`);
  }
  const eventsKey = env[E.eventsKey] ? readEventsKey(env[E.eventsKey]!) : null;
  if (env[E.eventsKey] && !eventsKey) problems.push(`INVALID_${E.eventsKey}`);
  if (problems.length) return { state: "refused", problems };
  return { state: "ready", eventsKey: MAIL_PROVIDER === "sendgrid" ? eventsKey : null, to: (product) => (product && env[E[product]]) || env[E.fallback]! };
}

const REQUEST_WORDS: Readonly<Record<DataRequestType, string>> = {
  access: "verilerine erişim",
  delete: "verilerinin silinmesi",
  correct: "verilerinin düzeltilmesi",
};
const PRODUCT_WORDS: Readonly<Record<DataRequestProduct, string>> = { lifeos: "LifeOS", motion: "Ostinato" };
const REQUEST_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** Plain text only, and every value comes from a closed list, is a date or a request number; anything else is refused. */
export function renderStaffNotice(data: Readonly<Record<string, unknown>>): { subject: string; text: string } {
  const { requestId, requestType, product, receivedAt, pageLanguage } = data;
  const words = Object.hasOwn(REQUEST_WORDS, String(requestType)) ? REQUEST_WORDS[requestType as DataRequestType] : undefined;
  const received = new Date(String(receivedAt));
  if (!words || typeof requestId !== "string" || !REQUEST_ID.test(requestId) || Number.isNaN(received.getTime())
    || !(product === null || isDataRequestProduct(product))
    || !(pageLanguage === null || (typeof pageLanguage === "string" && isLocale(pageLanguage)))) {
    throw new Error("staff notice data is invalid");
  }
  const where = product ? PRODUCT_WORDS[product] : "ürün belirtilmemiş";
  return {
    subject: `Doğrulanmış veri talebi: ${words} (${where})`,
    text: [
      "Bir kişi veri talebini e-postasındaki bağlantıyla doğruladı. Kayıt henüz kapatılmadıysa talep bizde bekliyor.",
      [
        `Talep: ${words}`,
        `Ürün: ${where}`,
        `Talep numarası: ${requestId}`,
        `Geliş: ${formatDate(received, "tr-TR", { timeZone: "Europe/Istanbul", dateStyle: "long", timeStyle: "short" })} (İstanbul)`,
        ...(pageLanguage ? [`Sayfa dili: ${pageLanguage}`] : []),
      ].join("\n"),
      "Kişinin adresi bu postada bilerek yok; kayıtta talep numarasının yanındadır.",
      `Önce işi üründe bitir, sonra kaydı kapat (product: ${product ? `"${product}"` : "null"}).`,
      "Yula Lab",
    ].join("\n\n") + "\n",
  };
}
