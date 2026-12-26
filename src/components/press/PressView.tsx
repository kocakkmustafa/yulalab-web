import { PRESS_FILES, type PressFile } from "@/data/press";
import { pressText, type PressTexts } from "@/data/press-texts";
import { company } from "@/data/company";
import { text } from "@/lib/localized";
import { formatBytes, pressDownloadPath, pressProducts, pressScreens, pressThumb, type PressProduct, type PressScreen } from "@/lib/press";
import type { ScreenAltKey } from "@/data/product-screens";
import { EyebrowChip } from "@/components/common/EyebrowChip";
import { GlassSheen } from "@/components/common/GlassSheen";

const STATE_KEY = { live: "stLive", beta: "stBeta", research: "stResearch" } as const;
const LIST_COMMA: Record<string, string> = { ar: "، ", ja: "、", "zh-Hans": "，" };
/** Japanese and Chinese sentences join without a space. */
const joiner = (locale: string) => (locale === "ja" || locale === "zh-Hans" ? "" : " ");
const LINK = "underline underline-offset-4 decoration-ink-500 hover:decoration-ink-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ink-50 rounded-sm";

function originLine(t: PressTexts, file: PressFile): string {
  if (file.origin === "mark") return t.orMark;
  if (file.origin === "icon") return t.orIcon;
  return t.orLogo;
}

/** A date or a version stays in one piece and keeps its own direction inside a right-to-left line. */
function Isolated({ children }: { children: string }) {
  return <bdi dir="ltr" className="whitespace-nowrap">{children}</bdi>;
}

function FileCard({ file, t, locale }: { file: PressFile; t: PressTexts; locale: string }) {
  const thumb = pressThumb(file);
  const dimensions = file.width && file.height ? `${file.width} × ${file.height}` : null;
  return (
    <li className="glass rounded-2xl p-4 flex flex-col gap-3 min-w-0">
      <div className="flex h-44 items-center justify-center rounded-xl bg-ink-50/[0.04] p-3">
        {/* Icons and marks are named by the download link below them. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={thumb.src} width={thumb.width} height={thumb.height} alt="" loading="lazy" decoding="async" className="max-h-full w-auto max-w-full object-contain" />
      </div>
      <p className="text-[13.5px] leading-[1.6] text-ink-300">{originLine(t, file)}</p>
      <dl className="text-[13px] text-ink-300 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
        <dt className="text-ink-400">{t.format}</dt>
        <dd className="text-start"><bdi dir="ltr">{file.format}{dimensions ? ` · ${dimensions}` : ""}</bdi></dd>
        <dt className="text-ink-400">{t.size}</dt>
        <dd className="text-start"><bdi dir="ltr">{formatBytes(file.bytes, locale)}</bdi></dd>
      </dl>
      <a href={pressDownloadPath(file)} download className={`${LINK} inline-flex min-h-[44px] items-center text-[14.5px] text-ink-50 w-fit`}>
        {t.download}:&nbsp;<bdi dir="ltr">{file.file}</bdi>
      </a>
    </li>
  );
}

/** A real app screen: the site's own file, a fixed-height box, the site's own alternative text, format, pixels, size and date. */
function ScreenCard({ screen, alt, t, locale }: { screen: PressScreen; alt: string; t: PressTexts; locale: string }) {
  const { record } = screen;
  return (
    <li className="glass rounded-2xl p-4 flex flex-col gap-3 min-w-0">
      <div className="flex h-72 items-center justify-center rounded-xl bg-ink-50/[0.04] p-3">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={screen.thumb} width={record.width} height={record.height} alt={alt} loading="lazy" decoding="async" className="max-h-full w-auto max-w-full object-contain" />
      </div>
      <p className="text-[13.5px] leading-[1.6] text-ink-300">{t.orScreen}</p>
      <dl className="text-[13px] text-ink-300 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
        <dt className="text-ink-400">{t.format}</dt>
        <dd className="text-start"><bdi dir="ltr">PNG · {record.width} × {record.height}</bdi></dd>
        <dt className="text-ink-400">{t.size}</dt>
        <dd className="text-start"><bdi dir="ltr">{formatBytes(record.bytes, locale)}</bdi></dd>
        <dt className="text-ink-400">{t.capturedOn}</dt>
        <dd className="text-start"><Isolated>{record.capturedAt}</Isolated></dd>
      </dl>
      <a href={screen.path} download className={`${LINK} inline-flex min-h-[44px] items-center text-[14.5px] text-ink-50 w-fit`}>
        {t.download}:&nbsp;<bdi dir="ltr">{screen.path.split("/").pop()}</bdi>
      </a>
    </li>
  );
}

function ProductSection({ product, screens, screenAlts, t, locale }: { product: PressProduct; screens: PressScreen[]; screenAlts: Partial<Record<ScreenAltKey, string>>; t: PressTexts; locale: string }) {
  const state = t[STATE_KEY[product.lifecycle as keyof typeof STATE_KEY]];
  return (
    <section aria-labelledby={`press-${product.slug}`} className="mt-10">
      <h3 id={`press-${product.slug}`} className="font-display text-[22px] text-ink-50">{product.name}</h3>
      <p className="mt-2 text-[14.5px] leading-[1.7] text-ink-300">
        {state}
        {product.lifecycle === "research" ? ` · ${t.noStore}` : null}
        {product.version ? (
          <>
            {" · "}{t.version} <Isolated>{product.version.value}</Isolated>
            {" ("}<bdi>{t.appStore}</bdi>{LIST_COMMA[locale] ?? ", "}{t.readOn} <Isolated>{product.version.readOn}</Isolated>{")"}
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
      {screens.length > 0 ? (
        <ul className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {screens.map((screen) => {
            const alt = screenAlts[screen.altKey];
            // A screen without its alternative text is a build fault, never a picture without a description.
            if (!alt) throw new Error(`press page: no alternative text for ${screen.path} in ${locale}`);
            return <ScreenCard key={screen.path} screen={screen} alt={alt} t={t} locale={locale} />;
          })}
        </ul>
      ) : null}
    </section>
  );
}

/** The first sentence only (the site's short description is two sentences in some languages). */
function firstSentence(s: string): string {
  return s.match(/^.*?(?:[.\u0964](?=\s|$)|\u3002)/u)?.[0] ?? s;
}

export function PressView({
  locale,
  email,
  rulesApproved,
  screens = pressScreens(),
  screenAlts = {},
}: {
  locale: string;
  email: string;
  rulesApproved: boolean;
  /** Real app screens with a complete record (none until the captures are in). */
  screens?: PressScreen[];
  /** The site's own alternative texts (messages `productScreens`), passed by the page. */
  screenAlts?: Partial<Record<ScreenAltKey, string>>;
}) {
  const t = pressText(locale);
  // The description is the site's own words (company.ts, translated in the site's content files) plus two lines of ours.
  const short = text(locale, company.shortDescription.tr, company.shortDescription.en);
  const j = joiner(locale);
  const medium = `${short}${j}${t.founder}`;
  const long = `${medium}${j}${t.missionLead}${j}${text(locale, company.mission.tr, company.mission.en)}${j}${t.researchNote}`;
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
              <div><dt className="text-[12px] uppercase tracking-widest text-ink-400">{t.lShort}</dt><dd className="mt-1">{firstSentence(short)}</dd></div>
              <div><dt className="text-[12px] uppercase tracking-widest text-ink-400">{t.lMedium}</dt><dd className="mt-1">{medium}</dd></div>
              <div><dt className="text-[12px] uppercase tracking-widest text-ink-400">{t.lLong}</dt><dd className="mt-1">{long}</dd></div>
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
            {products.map((product) => <ProductSection key={product.slug} product={product} screens={screens.filter((s) => s.slug === product.slug)} screenAlts={screenAlts} t={t} locale={locale} />)}
          </section>

          <section aria-labelledby="press-missing" className="mt-14">
            <h2 id="press-missing" className="font-display text-[24px] text-ink-50">{t.missingTitle}</h2>
            <p className="mt-2 max-w-3xl text-[14.5px] leading-[1.7] text-ink-300">{t.missingBody}</p>
          </section>

          <section aria-labelledby="press-rights" className="mt-12">
            <h2 id="press-rights" className="font-display text-[24px] text-ink-50">{t.rightsTitle}</h2>
            {/* The founder-approved sentence (PRESS_USE_RULES_APPROVED); before it, only the fact that the rules are being confirmed. */}
            <p className="mt-2 max-w-3xl text-[14.5px] leading-[1.7] text-ink-300">{rulesApproved ? t.rules.replace("{email}", email) + (screens.length > 0 ? joiner(locale) + t.screenNote : "") : t.rightsBody}</p>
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
