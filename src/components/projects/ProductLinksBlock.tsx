import { Link } from "@/i18n/navigation";
import { supportHref } from "@/data/support-faq";
import type { ProductPublicRecord } from "@/lib/types";

/**
 * WEB-072: the access links of one product page (support, privacy, delete account) in a single block.
 * Every target comes from the product's public-registry record and nothing else: a link the record does
 * not name is not shown, and no address is invented here. Store buttons stay in the page's primary action
 * row (they come from the project's own store slots, not from the registry).
 */
/**
 * WEB-180-B: an outside delete-account address used to show only while its dated verification window was
 * open, which froze a clock reading into static HTML. The site already answers a permanent redirect (308)
 * from its own alias to that address, so the link points at the alias and no date decides anything.
 * An outside address without an alias here is not shown.
 */
const OUTSIDE_DELETE_ALIAS: Record<string, string> = { braavolabs: "/delete-account/braavolabs" };

function deleteAccountHref(record: ProductPublicRecord): string | undefined {
  const url = record.deleteAccountUrl;
  if (!url) return undefined;
  if (url.startsWith("/")) return url;
  return OUTSIDE_DELETE_ALIAS[record.slug];
}

const LINK = "hover:text-ink-50 transition-colors focusable";

export type ProductLinksLabels = { support: string; privacy: string; deleteAccount: string };

export function ProductLinksBlock({
  record,
  labels,
}: {
  record: ProductPublicRecord | undefined;
  labels: ProductLinksLabels;
}) {
  if (!record) return null;
  const items = [
    { id: "support", href: supportHref(record.slug, record.supportUrl), label: labels.support },
    { id: "privacy", href: record.privacyUrl, label: labels.privacy },
    { id: "delete-account", href: deleteAccountHref(record), label: labels.deleteAccount },
  ].filter((item): item is { id: string; href: string; label: string } => Boolean(item.href));
  if (items.length === 0) return null;

  return (
    <p
      className="mt-6 flex flex-wrap gap-x-5 gap-y-2 font-mono text-[10.5px] tracking-[0.16em] uppercase text-ink-400"
      data-testid="product-links"
    >
      {items.map((item) =>
        item.href.startsWith("https://") ? (
          <a
            key={item.id}
            href={item.href}
            target="_blank"
            rel="noopener noreferrer"
            className={LINK}
            data-testid={`access-${item.id}`}
          >
            {item.label}
          </a>
        ) : (
          <Link key={item.id} href={item.href} prefetch={false} className={LINK} data-testid={`access-${item.id}`}>
            {item.label}
          </Link>
        ),
      )}
    </p>
  );
}
