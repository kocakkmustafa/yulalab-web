import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import { NextIntlClientProvider, hasLocale } from "next-intl";
import { getMessages, setRequestLocale } from "next-intl/server";
import { pickMessages, SEGMENT_MESSAGE_PATHS, type MessageSegment } from "@/i18n/client-namespaces";
import { routing } from "@/i18n/routing";

/** YL-041: the texts a section's own client components read, sent only with the pages of that section. */
export async function SegmentMessages({ segment, params, children }: {
  segment: MessageSegment;
  params: Promise<{ locale: string }>;
  children: ReactNode;
}) {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  setRequestLocale(locale);
  const messages = pickMessages(await getMessages({ locale }), SEGMENT_MESSAGE_PATHS[segment]);
  return <NextIntlClientProvider locale={locale} messages={messages}>{children}</NextIntlClientProvider>;
}
