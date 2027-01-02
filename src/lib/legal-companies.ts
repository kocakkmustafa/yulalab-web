import { LEGAL_COMPANIES, LEGAL_COMPANY_NAMES, type LegalCompanies, type LegalCompanyName } from "@/data/legal-recipients";
import { companyChoices, PRIVACY_NOTICE, type PrivacyNotice } from "@/data/privacy-notice";
import type { Locale } from "@/i18n/locales";

/** The value in a text that stands for the chosen company. */
export const companyToken = (name: LegalCompanyName) => `${name}Company`;
export const COMPANY_TOKENS: readonly string[] = LEGAL_COMPANY_NAMES.map(companyToken);

/** The company a value stands for, `null` for any other value. The build stops on a company that is not chosen. */
export function companyValue(token: string, locale: Locale, notice: PrivacyNotice | null = PRIVACY_NOTICE, companies: LegalCompanies = LEGAL_COMPANIES): string | null {
  const name = LEGAL_COMPANY_NAMES.find((one) => companyToken(one) === token);
  if (!name) return null;
  const choice = companies[name];
  if (choice === null) throw new Error(`company ${name}: not chosen`);
  if (!notice) throw new Error(`company ${name}: no privacy notice`);
  if (!companyChoices(notice, name).includes(choice)) throw new Error(`company ${name}: ${choice} is none of this sender`);
  return notice.companies[name][choice][locale];
}
