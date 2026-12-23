import { createPublicKey, type KeyObject, verify } from "node:crypto";
import { isLocale } from "@/i18n/locales";
import { formatDate } from "@/lib/locale-format";
import { DATA_REQUEST_PRODUCTS, type DataRequestProduct, type DataRequestType, isDataRequestProduct } from "@/server/data-requests";

/**
 * The note to the person on our side who handles a verified data request (YL-063, docs/operations/staff-notice.md):
 * the switch, who gets it, its words, and the provider's signed proof that it arrived.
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
      /** Set: only the provider's own word "delivered" ends a note. */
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
  return { state: "ready", eventsKey, to: (product) => (product && env[E[product]]) || env[E.fallback]! };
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

export type MailEvent = Readonly<{ outboxId: string; kind: "delivered" | "refused"; mark: string }>;

/** A time stamp as the database writes it: the marker we gave the provider with the mail (MailMessage.sendMark). */
const SEND_MARK = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d{1,6})?[+-]\d{2}(?::\d{2})?$/;

/** Signed by the provider over the time stamp and the exact body. Anything odd is "no". */
export function mailEventsSigned(key: KeyObject, timestamp: string | null, signature: string | null, body: string): boolean {
  if (!timestamp || !/^\d{1,12}$/.test(timestamp) || !signature) return false;
  try {
    return verify("sha256", Buffer.from(timestamp + body, "utf8"), key, Buffer.from(signature, "base64"));
  } catch {
    return false;
  }
}

/** The provider reports the whole account. Only final answers about rows of our queue are kept; addresses are not read. */
export function readMailEvents(body: string): MailEvent[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  return parsed.flatMap((entry: unknown): MailEvent[] => {
    if (typeof entry !== "object" || entry === null) return [];
    const { yulalab_outbox_id: outboxId, yulalab_send: mark, event } = entry as Record<string, unknown>;
    const kind = event === "delivered" ? "delivered" : event === "bounce" || event === "dropped" ? "refused" : null;
    if (!kind || typeof outboxId !== "string" || !REQUEST_ID.test(outboxId)
      || typeof mark !== "string" || !SEND_MARK.test(mark)) return [];
    return [{ outboxId, kind, mark }];
  });
}
