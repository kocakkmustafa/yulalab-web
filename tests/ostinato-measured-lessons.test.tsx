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
// The page with the published text, whichever text is on today; the next text is read from its own file below.
vi.mock("@/data/privacy-notice-switch", () => ({ PRIVACY_NOTICE_LIVE: false, NEXT_NOTICE_VERSION: null }));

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
/** The two sentences on the single-note observation, on the privacy page and in its next text, which put the first one differently in two languages. */
const RETIRED_OBSERVATION: Record<Locale, readonly string[]> = {
  tr: ["Ostinato'nun gitar kursunda isteğe bağlı tek nota gözlemini siz başlatır ve mikrofon iznini siz verirsiniz.", "Yaklaşık nota gözlemi doğruluk veya ustalık puanı üretmez ve dersi tamamlamaz."],
  en: ["In Ostinato's guitar course, you choose to start optional single-note observation and grant microphone permission.", "The approximate note observation does not produce a correctness or mastery score or complete a lesson."],
  "es-419": ["En el curso de guitarra de Ostinato, tú eliges iniciar la observación opcional de una sola nota y conceder permiso de micrófono.", "Esta observación aproximada no produce una puntuación de corrección o dominio ni completa una lección."],
  "pt-BR": ["No curso de guitarra do Ostinato, você escolhe iniciar a observação opcional de uma única nota e concede permissão de microfone.", "No curso de violão do Ostinato, você escolhe iniciar a observação opcional de uma única nota e concede permissão de microfone.", "Essa observação aproximada não produz pontuação de acerto ou domínio nem conclui uma aula."],
  de: ["Im Gitarrenkurs von Ostinato können Sie die optionale Einzeltonbeobachtung selbst starten und die Mikrofonberechtigung erteilen.", "Die ungefähre Tonbeobachtung bewertet weder Richtigkeit noch Beherrschung und schließt keine Lektion ab."],
  fr: ["Dans le cours de guitare d'Ostinato, vous choisissez de lancer l'observation facultative d'une note isolée et d'accorder l'autorisation du microphone.", "Cette observation approximative ne produit aucun score de justesse ou de maîtrise et ne valide pas de leçon."],
  ja: ["Ostinatoのギターコースでは、任意で単音の観測を開始し、マイクの使用を許可できます。", "おおよその音名の観測は正確さや習熟を採点せず、レッスンを完了扱いにもしません。"],
  ar: ["في دورة الغيتار لدى Ostinato، تختار تشغيل الملاحظة الاختيارية لنغمة واحدة ومنح إذن الميكروفون.", "في دورة الجيتار لدى Ostinato، تختار تشغيل الملاحظة الاختيارية لنغمة واحدة ومنح إذن الميكروفون.", "لا تنتج ملاحظة النغمة التقريبية درجة لتقييم صحة العزف أو إتقانه، ولا تُكمل درسًا."],
  it: ["Nel corso di chitarra di Ostinato scegli tu se avviare l'osservazione facoltativa di una singola nota e autorizzare il microfono.", "La nota approssimativa non produce punteggi di correttezza o padronanza e non completa lezioni."],
  ko: ["Ostinato 기타 과정에서는 단음 관찰을 직접 시작하고 마이크를 허용할 수 있습니다.", "대략적인 음 관찰은 정확도·숙련 점수나 수업 완료를 생성하지 않습니다."],
  id: ["Pada kursus gitar Ostinato, Anda memilih memulai pengamatan nada tunggal opsional dan memberikan izin mikrofon.", "Pengamatan perkiraan nada tidak menghasilkan skor ketepatan atau penguasaan dan tidak menyelesaikan pelajaran."],
  pl: ["W gitarowym kursie Ostinato samodzielnie uruchamiasz opcjonalną obserwację nuty i zezwalasz na mikrofon.", "Przybliżona obserwacja nie ocenia poprawności ani opanowania i nie zalicza lekcji."],
  hi: ["Ostinato के गिटार पाठ्यक्रम में आप वैकल्पिक एकल-स्वर अवलोकन शुरू करके माइक्रोफ़ोन की अनुमति देते हैं।", "अनुमानित स्वर का अवलोकन शुद्धता या दक्षता का स्कोर नहीं बनाता और पाठ पूरा नहीं करता।"],
  "zh-Hans": ["在 Ostinato 吉他课程中，您可以选择启动单音观察并授予麦克风权限。", "大致音名观察不会生成演奏正确性或熟练度评分，也不会完成课时。"],
};
const OPENING: Record<Locale, string> = {
  tr: "Ostinato'da ölçülü dersleri siz başlatır, mikrofona siz izin verirsiniz.",
  en: "In Ostinato you start the measured lessons and give the microphone permission yourself.",
  "es-419": "En Ostinato, tú inicias las lecciones medidas y tú concedes el permiso de micrófono.",
  "pt-BR": "No Ostinato, você mesmo inicia as aulas medidas e concede a permissão do microfone.",
  de: "In Ostinato starten Sie die gemessenen Lektionen selbst und erteilen selbst die Mikrofonberechtigung.",
  fr: "Dans Ostinato, vous lancez vous-même les leçons mesurées et accordez vous-même l'autorisation du microphone.",
  ja: "Ostinatoでは、測定付きのレッスンはご自身で開始し、マイクの使用もご自身で許可します。",
  ar: "في Ostinato تبدأ الدروس المقيسة بنفسك وتمنح إذن الميكروفون بنفسك.",
  it: "In Ostinato sei tu ad avviare le lezioni misurate e a concedere l'accesso al microfono.",
  ko: "Ostinato에서는 측정 레슨을 직접 시작하고 마이크도 직접 허용합니다.",
  id: "Di Ostinato, Anda sendiri yang memulai pelajaran terukur dan memberikan izin mikrofon.",
  pl: "W Ostinato samodzielnie rozpoczynasz mierzone lekcje i zezwalasz na mikrofon.",
  hi: "Ostinato में मापे जाने वाले पाठ आप खुद शुरू करते हैं और माइक्रोफ़ोन की अनुमति खुद देते हैं।",
  "zh-Hans": "在 Ostinato 中，测评课时由您自己开始，麦克风权限也由您自己授予。",
};
const LOCKED: Record<Locale, string> = {
  tr: "Mikrofonsuz çalışabilirsiniz, ama ölçülü dersler geçilmiş sayılmaz ve sonraki bölümler kilitli kalabilir.",
  en: "You can practice without the microphone, but measured lessons then do not count as passed and later parts can stay locked.",
  "es-419": "Puedes practicar sin micrófono, pero entonces las lecciones medidas no cuentan como aprobadas y las partes siguientes pueden seguir bloqueadas.",
  "pt-BR": "Você pode praticar sem o microfone, mas então as aulas medidas não contam como aprovadas e as partes seguintes podem continuar bloqueadas.",
  de: "Sie können ohne Mikrofon üben, doch gemessene Lektionen gelten dann nicht als bestanden, und spätere Teile können gesperrt bleiben.",
  fr: "Vous pouvez travailler sans microphone, mais les leçons mesurées ne comptent alors pas comme réussies et les parties suivantes peuvent rester verrouillées.",
  ja: "マイクなしでも練習できますが、その場合、測定付きのレッスンは合格扱いにならず、以降の部分がロックされたままになることがあります。",
  ar: "يمكنك التدرّب دون ميكروفون، لكن الدروس المقيسة لا تُعدّ حينها مجتازة وقد تبقى الأجزاء التالية مقفلة.",
  it: "Puoi esercitarti senza microfono, ma allora le lezioni misurate non risultano superate e le parti successive possono restare bloccate.",
  ko: "마이크 없이도 연습할 수 있지만, 그러면 측정 레슨은 통과로 인정되지 않고 다음 부분이 잠긴 채로 남을 수 있습니다.",
  id: "Anda bisa berlatih tanpa mikrofon, tetapi pelajaran terukur tidak dianggap lulus dan bagian berikutnya bisa tetap terkunci.",
  pl: "Możesz ćwiczyć bez mikrofonu, ale wtedy mierzone lekcje nie są zaliczone i kolejne części mogą pozostać zablokowane.",
  hi: "आप बिना माइक्रोफ़ोन के अभ्यास कर सकते हैं, पर तब मापे जाने वाले पाठ उत्तीर्ण नहीं माने जाते और आगे के भाग बंद रह सकते हैं।",
  "zh-Hans": "您可以不用麦克风练习，但测评课时将不算通过，后续部分可能保持锁定。",
};
/** The scene shows the agreed line, whole: it names no result of the products (`e2e/home-scene-6.spec.ts`). */
const SCENE: Record<Locale, string> = {
  tr: "Uygulama yalnız sen başlatınca dinler. Sesin cihazında kalır.",
  en: "The app listens only when you start it. Your sound stays on your device.",
  "es-419": "La app solo escucha cuando tú la inicias. Tu sonido se queda en tu dispositivo.",
  "pt-BR": "O app só ouve quando você o inicia. Seu som fica no seu aparelho.",
  de: "Die App hört nur zu, wenn Sie sie starten. Ihr Ton bleibt auf Ihrem Gerät.",
  fr: "L’application n’écoute que lorsque vous la lancez. Votre son reste sur votre appareil.",
  ja: "アプリが聞き取るのは、あなたが始めたときだけです。あなたの音は端末の中にとどまります。",
  ar: "لا يستمع التطبيق إلا حين تشغّله أنت. يبقى صوتك على جهازك.",
  it: "L'app ascolta solo quando la avvii tu. Il tuo suono resta sul tuo dispositivo.",
  ko: "앱은 직접 시작할 때만 듣습니다. 소리는 기기에 남습니다.",
  id: "Aplikasi hanya mendengarkan saat kamu memulainya. Suaramu tetap di perangkatmu.",
  pl: "Aplikacja słucha tylko wtedy, gdy ją uruchomisz. Twój dźwięk zostaje na Twoim urządzeniu.",
  hi: "ऐप तभी सुनता है जब आप उसे शुरू करते हैं। आपकी आवाज़ आपके डिवाइस पर रहती है।",
  "zh-Hans": "只有当您启动时，应用才会听。您的声音留在您的设备上。",
};
const page = async (locale: Locale) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={{}}>{await MotionPrivacyPage({ params: Promise.resolve({ locale }) })}</NextIntlClientProvider>,
  );
const heading = (locale: Locale) => text(locale, "Mikrofonunuz, kameranız ve çalışma geçmişiniz", "Your microphone, camera and practice history");
/** The section under that heading. */
const section = (html: string, locale: Locale) => html.split("<section>").find((part) => part.split("</h2>")[0].includes(escaped(heading(locale))))!;
const START = "The first 39 guitar lessons are free, with no account.";
const card = productShowcase.ostinato.features.find(({ body }) => body.en.startsWith(START))!;
const NEXT = source.paragraphs["motion.recording"][0].text as Record<Locale, string>;

describe.each(SUPPORTED_LOCALES)("%s", (locale) => {
  const [completed, product, scene] = RETIRED[locale];
  const oldPage = [completed, ...RETIRED_OBSERVATION[locale]];

  it("the privacy page names the measured lessons and what stays locked", async () => {
    if (locale !== "en") expect(heading(locale)).not.toBe(heading("en"));
    const shown = plain(section(await page(locale), locale));
    expect(shown).toContain(escaped(OPENING[locale]));
    expect(shown).toContain(escaped(LOCKED[locale]));
    for (const words of oldPage) expect(shown).not.toContain(escaped(words));
  });

  it("the next text of the page says the same", () => {
    expect(NEXT[locale]).toContain(OPENING[locale]);
    expect(NEXT[locale]).toContain(LOCKED[locale]);
    for (const words of oldPage) expect(NEXT[locale]).not.toContain(words);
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

  it("the trust scene says the agreed line", () => {
    const line = JSON.parse(read(`messages/${locale}.json`)).home.scene6.rows.protection.lines.ostinato as string;
    expect(line).toBe(SCENE[locale]);
  });

  it("no catalogue keeps the retired words", () => {
    const files = locale === "tr" || locale === "en"
      ? [`messages/${locale}.json`, "src/app/[locale]/privacy/motion/page.tsx", "src/data/product-showcase.ts", "src/data/legal-text.json"]
      : [`messages/${locale}.json`, `messages/content-${locale}.json`, "src/data/legal-text.json"];
    for (const file of files) for (const words of [...oldPage, product, scene]) expect(read(file), `${file}: ${words}`).not.toContain(words);
  });
});
