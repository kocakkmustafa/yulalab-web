import type { ReactNode } from "react";

type Props = {
  /** The same in every language, never changed once published: it is part of an address that people keep. */
  id: string;
  /** The place the link leads to, when the element around the heading already has an address of its own. */
  to?: string;
  /** "div" is a line that only looked like a heading; in the new look it is one. */
  as?: "h2" | "h3" | "div";
  className?: string;
  /** The heading had this id before the new look, so it has it with the switch off too. */
  always?: boolean;
  children: ReactNode;
};

/**
 * A heading with a direct link. The link stands beside the heading, not in it, and is named by it: no new words in 14
 * languages, and its sign is drawn by the style sheet, so it is not in what a reader selects, copies or finds.
 */
export function LinkedHeading({ id, to = id, as = "h2", className, always = false, children }: Props) {
  if (process.env.NEXT_PUBLIC_JOURNEY_PAGES === "1") {
    const Heading = as === "div" ? "h2" : as;
    return (
      <div data-linked-heading="">
        <Heading id={id} className={className}>{children}</Heading>
        <a href={`#${to}`} aria-labelledby={id} />
      </div>
    );
  }
  const Plain = as;
  return <Plain id={always ? id : undefined} className={className}>{children}</Plain>;
}
