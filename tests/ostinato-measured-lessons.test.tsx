import fs from "node:fs";
import path from "node:path";
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import MotionPrivacyPage from "@/app/[locale]/privacy/motion/page";
import { ProductFeatures } from "@/components/projects/ProductShowcase";
import source from "@/data/legal-text.json";
import { LEGAL_VERSIONS } from "@/data/legal-versions";
import { productShowcase } from "@/data/product-showcase";
import { SUPPORTED_LOCALES, type Locale } from "@/i18n/locales";
import { text } from "@/lib/localized";

vi.mock("next-intl/server", () => ({ setRequestLocale: () => undefined }));
vi.mock("@/i18n/navigation", () => ({ Link: "a" }));

/**
 * The microphone in Ostinato: measured lessons are passed with it and some of them open the next part of the course. The Motion
 * privacy page (today's and the next text), the product page and the trust scene of the home page say so in every language, and
 * no place says that the course can be completed without it or that it is only optional.
 */
const root = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");
const escaped = (value: string) => renderToStaticMarkup(<>{value}</>);
const plain = (html: string) => html.replace(/<[^>]+>/g, " ");

/** The retired words of each language: on the privacy page, on the product page and in the trust scene. */
const RETIRED: Record<Locale, readonly [completed: string, product: string, scene: string]> = {
  tr: ["Kurs mikrofonsuz tamamlanabilir.", "Gitarın ilk seviyesi (39 ders) ücretsizdir ve hesap gerektirmez; mikrofonlu pratik isteğe bağlıdır.", "İlk sürümde gitar kursunda mikrofon isteğe bağlıdır."],
  en: ["You can complete the course without it.", "The first level of guitar (39 lessons) is free and needs no account, and practising with the microphone is optional.", "In the first release, the microphone in the guitar course is optional."],
  "es-419": ["Puedes completar el curso sin usarlo.", "El primer nivel de guitarra (39 lecciones) es gratuito y no requiere cuenta, y practicar con el micrófono es opcional.", "En el primer lanzamiento, el micrófono del curso de guitarra es opcional."],
  "pt-BR": ["Você pode concluir o curso sem ele.", "O primeiro nível de violão (39 aulas) é gratuito e não exige conta, e praticar com o microfone é opcional.", "Na primeira versão, o microfone no curso de violão é opcional."],
  de: ["Sie können den Kurs ohne Mikrofon abschließen.", "Die erste Stufe der Gitarre (39 Lektionen) ist kostenlos und erfordert kein Konto, und das Üben mit Mikrofon ist freiwillig.", "Im ersten Release ist das Mikrofon im Gitarrenkurs optional."],
  fr: ["Vous pouvez terminer le cours sans cette fonction.", "Le premier niveau de guitare (39 leçons) est gratuit et ne nécessite pas de compte, et la pratique avec le microphone est facultative.", "Dans la première version, le microphone du cours de guitare est facultatif."],
  ja: ["マイクなしでもコースを完了できます。", "ギターの最初のレベル（39レッスン）は無料で、アカウントは不要です。マイクを使った練習は任意です。", "最初のリリースでは、ギターコースのマイクは任意です。"],
  ar: ["يمكنك إتمام الدورة دون هذه الميزة.", "المستوى الأول من الجيتار (39 درسًا) مجاني ولا يتطلب حسابًا، والتمرين باستخدام الميكروفون اختياري.", "في الإصدار الأول، الميكروفون في دورة الجيتار اختياري."],
  it: ["Il corso si può completare senza microfono.", "Il primo livello di chitarra (39 lezioni) è gratuito e non richiede un account, e la pratica con il microfono è facoltativa.", "Nella prima versione, il microfono nel corso di chitarra è facoltativo."],
  ko: ["마이크 없이도 과정을 마칠 수 있습니다.", "기타의 첫 레벨(39개 레슨)은 무료이며 계정이 필요 없고, 마이크를 사용한 연습은 선택 사항입니다.", "첫 출시에서는 기타 과정의 마이크가 선택 사항이에요."],
  id: ["Kursus dapat diselesaikan tanpa mikrofon.", "Level pertama gitar (39 pelajaran) gratis dan tidak memerlukan akun, dan berlatih dengan mikrofon bersifat opsional.", "Pada rilis pertama, mikrofon di kursus gitar bersifat opsional."],
  pl: ["Kurs można ukończyć bez niego.", "Pierwszy poziom gitary (39 lekcji) jest bezpłatny i nie wymaga konta, a ćwiczenie z mikrofonem jest opcjonalne.", "W pierwszym wydaniu mikrofon w kursie gitary jest opcjonalny."],
  hi: ["इसके बिना भी पाठ्यक्रम पूरा कर सकते हैं।", "गिटार का पहला स्तर (39 पाठ) मुफ़्त है और इसके लिए खाते की ज़रूरत नहीं, और माइक्रोफ़ोन के साथ अभ्यास करना वैकल्पिक है।", "पहले रिलीज़ में गिटार कोर्स में माइक्रोफ़ोन वैकल्पिक है।"],
  "zh-Hans": ["不用此功能也能完成课程。", "吉他的第一级（39 节课）免费，无需账户；使用麦克风练习是可选的。", "首个版本中，吉他课程里的麦克风是可选的。"],
};
const OPENING: Record<Locale, string> = {
  tr: "Ostinato'nun gitar ve kulak eğitimi kurslarında ölçülü dersleri siz başlatır ve mikrofon iznini siz verirsiniz.",
  en: "In Ostinato's guitar and ear-training courses, you choose to start the measured lessons and grant microphone permission.",
  "es-419": "En los cursos de guitarra y de entrenamiento auditivo de Ostinato, tú eliges iniciar las lecciones medidas y conceder el permiso de micrófono.",
  "pt-BR": "Nos cursos de violão e de treino auditivo do Ostinato, você escolhe iniciar as aulas medidas e concede a permissão de microfone.",
  de: "In den Kursen für Gitarre und Gehörbildung von Ostinato starten Sie die gemessenen Lektionen selbst und erteilen die Mikrofonberechtigung.",
  fr: "Dans les cours de guitare et de formation de l'oreille d'Ostinato, vous choisissez de lancer les leçons mesurées et d'accorder l'autorisation du microphone.",
  ja: "Ostinatoのギターコースと聴音コースでは、測定付きのレッスンをご自身で開始し、マイクの使用を許可します。",
  ar: "في دورتي الجيتار وتدريب الأذن لدى Ostinato، تختار بدء الدروس المقيسة ومنح إذن الميكروفون.",
  it: "Nei corsi di chitarra e di educazione dell'orecchio di Ostinato scegli tu se avviare le lezioni misurate e autorizzare il microfono.",
  ko: "Ostinato의 기타 과정과 청음 훈련 과정에서는 측정되는 레슨을 직접 시작하고 마이크 권한을 허용합니다.",
  id: "Pada kursus gitar dan latihan telinga Ostinato, Anda memilih memulai pelajaran terukur dan memberikan izin mikrofon.",
  pl: "W kursach gitary i treningu słuchu Ostinato samodzielnie uruchamiasz mierzone lekcje i zezwalasz na mikrofon.",
  hi: "Ostinato के गिटार और कान के प्रशिक्षण के पाठ्यक्रमों में आप मापे गए पाठ खुद शुरू करते हैं और माइक्रोफ़ोन की अनुमति देते हैं।",
  "zh-Hans": "在 Ostinato 的吉他课程和听音训练课程中，由您选择开始可衡量的课时并授予麦克风权限。",
};
const LOCKED: Record<Locale, string> = {
  tr: "Mikrofonsuz da çalışabilirsiniz, ama ölçülü dersler geçilmiş sayılmaz ve kursun sonraki bölümleri kilitli kalabilir.",
  en: "You can also practise without the microphone, but then measured lessons do not count as passed and later parts of the course can stay locked.",
  "es-419": "También puedes practicar sin el micrófono, pero entonces las lecciones medidas no se dan por superadas y las partes posteriores del curso pueden seguir bloqueadas.",
  "pt-BR": "Você também pode praticar sem o microfone, mas então as aulas medidas não contam como aprovadas e as partes seguintes do curso podem continuar bloqueadas.",
  de: "Sie können auch ohne Mikrofon üben, doch dann zählen gemessene Lektionen nicht als bestanden, und spätere Teile des Kurses können gesperrt bleiben.",
  fr: "Vous pouvez aussi vous exercer sans le microphone, mais les leçons mesurées ne sont alors pas validées et les parties suivantes du cours peuvent rester verrouillées.",
  ja: "マイクなしでも練習できますが、その場合、測定付きのレッスンは合格にならず、コースの先の部分がロックされたままになることがあります。",
  ar: "يمكنك أيضًا التمرّن دون الميكروفون، لكن الدروس المقيسة لا تُحتسب عندئذ مُجتازة، وقد تبقى الأجزاء اللاحقة من الدورة مقفلة.",
  it: "Puoi esercitarti anche senza microfono, ma allora le lezioni misurate non valgono come superate e le parti successive del corso possono restare bloccate.",
  ko: "마이크 없이도 연습할 수 있지만, 그 경우 측정되는 레슨은 통과로 처리되지 않으며 과정의 이후 부분이 잠긴 상태로 남을 수 있습니다.",
  id: "Anda juga dapat berlatih tanpa mikrofon, tetapi pelajaran terukur tidak dihitung lulus dan bagian kursus selanjutnya dapat tetap terkunci.",
  pl: "Możesz też ćwiczyć bez mikrofonu, ale wtedy mierzone lekcje nie są zaliczane, a dalsze części kursu mogą pozostać zablokowane.",
  hi: "आप माइक्रोफ़ोन के बिना भी अभ्यास कर सकते हैं, लेकिन तब मापे गए पाठ उत्तीर्ण नहीं गिने जाते और पाठ्यक्रम के आगे के हिस्से लॉक रह सकते हैं।",
  "zh-Hans": "您也可以不使用麦克风练习，但可衡量的课时不会计为通过，课程的后续部分可能保持锁定。",
};
/** The scene shows no "measured": it names no result of the products (`e2e/home-scene-6.spec.ts`). */
const SCENE: Record<Locale, string> = {
  tr: "Mikrofonu sen başlatırsın; mikrofonsuz bazı dersler geçilmiş sayılmaz.",
  en: "You start the microphone yourself; without it, some lessons do not count as passed.",
  "es-419": "Tú activas el micrófono; sin él, algunas lecciones no se dan por superadas.",
  "pt-BR": "Você mesmo ativa o microfone; sem ele, algumas aulas não contam como aprovadas.",
  de: "Sie starten das Mikrofon selbst; ohne Mikrofon zählen einige Lektionen nicht als bestanden.",
  fr: "C'est vous qui activez le microphone ; sans lui, certaines leçons ne sont pas validées.",
  ja: "マイクはご自身で起動します。マイクなしでは、一部のレッスンは合格になりません。",
  ar: "أنت من يشغّل الميكروفون؛ ومن دونه لا تُحتسب بعض الدروس مُجتازة.",
  it: "Il microfono lo avvii tu; senza, alcune lezioni non valgono come superate.",
  ko: "마이크는 직접 켜요. 마이크가 없으면 일부 레슨은 통과로 처리되지 않아요.",
  id: "Anda sendiri yang menyalakan mikrofon; tanpa mikrofon, sebagian pelajaran tidak dihitung lulus.",
  pl: "Mikrofon uruchamiasz samodzielnie; bez niego niektóre lekcje nie są zaliczane.",
  hi: "माइक्रोफ़ोन आप खुद चालू करते हैं; उसके बिना कुछ पाठ उत्तीर्ण नहीं गिने जाते।",
  "zh-Hans": "麦克风由您自己开启；不使用麦克风时，部分课时不会计为通过。",
};
const page = async (locale: Locale) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={{}}>{await MotionPrivacyPage({ params: Promise.resolve({ locale }) })}</NextIntlClientProvider>,
  );
const heading = (locale: Locale) => text(locale, "Kamera, mikrofon ve cihazdaki geçmiş", "Camera, microphone and on-device history");
/** The section under that heading. */
const section = (html: string, locale: Locale) => html.split("<section>").find((part) => part.split("</h2>")[0].includes(escaped(heading(locale))))!;
const START = "The first level of guitar (39 lessons) is free and needs no account.";
const card = productShowcase.ostinato.features.find(({ body }) => body.en.startsWith(START))!;
const NEXT = source.paragraphs["motion.recording"][0].text as Record<Locale, string>;

describe.each(SUPPORTED_LOCALES)("%s", (locale) => {
  const [completed, product, scene] = RETIRED[locale];

  it("the privacy page names the measured lessons and what stays locked", async () => {
    if (locale !== "en") expect(heading(locale)).not.toBe(heading("en"));
    const shown = plain(section(await page(locale), locale));
    expect(shown).toContain(escaped(OPENING[locale]));
    expect(shown).toContain(escaped(LOCKED[locale]));
    expect(shown).not.toContain(escaped(completed));
  });

  it("the next text of the page says the same", () => {
    expect(NEXT[locale]).toContain(OPENING[locale]);
    expect(NEXT[locale]).toContain(LOCKED[locale]);
    expect(NEXT[locale]).not.toContain(completed);
  });

  it("the page lists the change under its current version", async () => {
    const [change] = LEGAL_VERSIONS["privacy-motion"].current.changes;
    const [now] = /<aside[\s\S]*?<\/aside>/.exec(await page(locale))![0].split("<details");
    const words = text(locale, change.tr, change.en);
    if (locale !== "en") expect(words).not.toBe(change.en);
    expect(now).toContain(`<li>${escaped(words)}</li>`);
  });

  it("the product page says what is passed with the microphone", () => {
    const words = text(locale, card.body.tr, card.body.en);
    if (locale !== "en") expect(words).not.toBe(card.body.en);
    const html = renderToStaticMarkup(<ProductFeatures slug="ostinato" locale={locale} />);
    expect(html).toContain(escaped(words));
    expect(html).not.toContain(escaped(product));
  });

  it("the trust scene says that some lessons are not passed without it", () => {
    const line = JSON.parse(read(`messages/${locale}.json`)).home.scene6.rows.protection.lines.ostinato as string;
    expect(line.startsWith(SCENE[locale])).toBe(true);
    expect(line.slice(SCENE[locale].length).trim().length).toBeGreaterThan(40);
  });

  it("no catalogue keeps the retired words", () => {
    const files = locale === "tr" || locale === "en"
      ? [`messages/${locale}.json`, "src/app/[locale]/privacy/motion/page.tsx", "src/data/product-showcase.ts", "src/data/legal-text.json"]
      : [`messages/${locale}.json`, `messages/content-${locale}.json`, "src/data/legal-text.json"];
    for (const file of files) for (const words of [completed, product, scene]) expect(read(file), `${file}: ${words}`).not.toContain(words);
  });
});
