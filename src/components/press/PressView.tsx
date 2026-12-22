import { PRESS_FILES, type PressFile } from "@/data/press";
import { pressText, type PressTexts } from "@/data/press-texts";
import { company } from "@/data/company";
import { text } from "@/lib/localized";
import { formatBytes, pressCaptureRecord, pressDownloadPath, pressProducts, pressThumb, type PressProduct } from "@/lib/press";
import { EyebrowChip } from "@/components/common/EyebrowChip";
import { GlassSheen } from "@/components/common/GlassSheen";

const STATE_KEY = { live: "stLive", beta: "stBeta", research: "stResearch" } as const;
const LINK = "underline underline-offset-4 decoration-ink-500 hover:decoration-ink-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ink-50 rounded-sm";

function originLine(t: PressTexts, file: PressFile): string {
  if (file.origin === "mark") return t.orMark;
  if (file.origin === "icon") return t.orIcon;
  if (file.origin === "logo") return t.orLogo;
  return t.orCapture.replace("{date}", pressCaptureRecord(file)?.capturedAt ?? "");
}

function FileCard({ file, t, locale }: { file: PressFile; t: PressTexts; locale: string }) {
  const thumb = pressThumb(file);
  const capture = pressCaptureRecord(file);
  const alt = capture ? text(locale, capture.alt.tr, capture.alt.en) : "";
  const dimensions = file.width && file.height ? `${file.width} × ${file.height}` : null;
  return (
    <li className="glass rounded-2xl p-4 flex flex-col gap-3 min-w-0">
      <div className="flex items-center justify-center rounded-xl bg-ink-50/[0.04] p-3">
        {/* A capture carries the alt text of its record; icons and marks are named by the download link below them. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={thumb.src} width={thumb.width} height={thumb.height} alt={alt} loading="lazy" decoding="async" className="max-h-44 w-auto max-w-full object-contain" />
      </div>
      <p className="text-[13.5px] leading-[1.6] text-ink-300">{originLine(t, file)}</p>
      <dl className="text-[13px] text-ink-300 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
        <dt className="text-ink-400">{t.format}</dt>
        <dd dir="ltr" className="text-start">{file.format}{dimensions ? ` · ${dimensions}` : ""}</dd>
        <dt className="text-ink-400">{t.size}</dt>
        <dd dir="ltr" className="text-start">{formatBytes(file.bytes, locale)}</dd>
      </dl>
      <a href={pressDownloadPath(file)} download className={`${LINK} text-[14.5px] text-ink-50 w-fit`}>
        {t.download}: <span dir="ltr">{file.file}</span>
      </a>
    </li>
  );
}

function ProductSection({ product, t, locale }: { product: PressProduct; t: PressTexts; locale: string }) {
  const state = t[STATE_KEY[product.lifecycle as keyof typeof STATE_KEY]];
  return (
    <section aria-labelledby={`press-${product.slug}`} className="mt-10">
      <h3 id={`press-${product.slug}`} className="font-display text-[22px] text-ink-50">{product.name}</h3>
      <p className="mt-2 text-[14.5px] leading-[1.7] text-ink-300">
        {state}
        {product.lifecycle === "research" ? ` · ${t.noStore}` : null}
        {product.version ? (
          <>
            {" · "}{t.version} <span dir="ltr">{product.version.value}</span>
            {" "}<bdi>({t.appStore}, {t.readOn} <span dir="ltr">{product.version.readOn}</span>)</bdi>
          </>
        ) : null}
        {product.appStoreUrl ? (
          <>
            {" · "}
            <a href={product.appStoreUrl} rel="noopener" className={LINK}>{t.appStore}</a>
          </>
        ) : null}
      </p>
      {product.files.length > 0 ? (
        <ul className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {product.files.map((file) => <FileCard key={file.file} file={file} t={t} locale={locale} />)}
        </ul>
      ) : null}
    </section>
  );
}

export function PressView({ locale, email, rulesApproved }: { locale: string; email: string; rulesApproved: boolean }) {
  const t = pressText(locale);
  const products = pressProducts();
  const mark = PRESS_FILES.filter((f) => f.product === null);
  return (
    <div className="page-enter relative">
      <GlassSheen />
      <div className="ambient" aria-hidden />
      <div className="relative pt-32 pb-20 lg:pt-40">
        <div className="max-w-5xl mx-auto px-6 lg:px-10">
          <div aria-hidden="true"><EyebrowChip>{t.title}</EyebrowChip></div>
          <h1 className="mt-6 font-display font-extrabold text-ink-50 leading-[0.98] tracking-tightest text-[40px] sm:text-[52px]">{t.title}</h1>
          <p className="mt-5 max-w-3xl text-[15.5px] leading-[1.75] text-ink-300">{t.lede}</p>

          <section aria-labelledby="press-about" className="mt-12">
            <h2 id="press-about" className="font-display text-[28px] text-ink-50">{t.aboutTitle}</h2>
            <dl className="mt-4 max-w-3xl space-y-5 text-[15.5px] leading-[1.75] text-ink-200">
              <div><dt className="text-[12px] uppercase tracking-widest text-ink-400">{t.lShort}</dt><dd className="mt-1">{t.short}</dd></div>
              <div><dt className="text-[12px] uppercase tracking-widest text-ink-400">{t.lMedium}</dt><dd className="mt-1">{t.medium}</dd></div>
              <div><dt className="text-[12px] uppercase tracking-widest text-ink-400">{t.lLong}</dt><dd className="mt-1">{t.long}</dd></div>
            </dl>
          </section>

          <section aria-labelledby="press-products" className="mt-14">
            <h2 id="press-products" className="font-display text-[28px] text-ink-50">{t.productsTitle}</h2>
            <p className="mt-2 text-[14.5px] text-ink-300">{t.filesLede}</p>
            <section aria-labelledby="press-yula" className="mt-10">
              <h3 id="press-yula" className="font-display text-[22px] text-ink-50">{company.name}</h3>
              <ul className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {mark.map((file) => <FileCard key={file.file} file={file} t={t} locale={locale} />)}
              </ul>
            </section>
            {products.map((product) => <ProductSection key={product.slug} product={product} t={t} locale={locale} />)}
          </section>

          <section aria-labelledby="press-missing" className="mt-14">
            <h2 id="press-missing" className="font-display text-[24px] text-ink-50">{t.missingTitle}</h2>
            <p className="mt-2 max-w-3xl text-[14.5px] leading-[1.7] text-ink-300">{t.missingBody}</p>
          </section>

          <section aria-labelledby="press-rights" className="mt-12">
            <h2 id="press-rights" className="font-display text-[24px] text-ink-50">{t.rightsTitle}</h2>
            {/* Until the founder approves the wording of the rules (PRESS_USE_RULES_APPROVED), only this fact is stated. */}
            {!rulesApproved ? <p className="mt-2 max-w-3xl text-[14.5px] leading-[1.7] text-ink-300">{t.rightsBody}</p> : null}
          </section>

          <section aria-labelledby="press-contact" className="mt-12">
            <h2 id="press-contact" className="font-display text-[24px] text-ink-50">{t.contactTitle}</h2>
            <p className="mt-2 text-[14.5px] leading-[1.7] text-ink-300">
              {t.contactLead} <a href={`mailto:${email}`} dir="ltr" className={LINK}>{email}</a>
            </p>
          </section>
        </div>
      </div>
    </div>
  );
}
