import { useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import { ArrowLeft } from "@/components/common/icons";

export default function NotFound() {
  const t = useTranslations("notFound");
  const tc = useTranslations("common");

  return (
    <div className="page-enter lost-box">
      <div className="lost-label">
        404
      </div>
      <h1 className="lost-code">
        {t("title")}
      </h1>
      <Link
        href="/"
        className="border-white/15 transition-colors lost-more"
      >
        <ArrowLeft size={14} strokeWidth={2} className="rtl:-scale-x-100" /> {tc("home")}
      </Link>
    </div>
  );
}
