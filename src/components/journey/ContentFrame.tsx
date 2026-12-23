import type { ReactNode } from "react";
import styles from "./content.module.css";

/** The look of a content page around the page as it is. Asked for by `contentPage` only while the switch is on. */
export function ContentFrame({ children }: { children: ReactNode }) {
  return (
    <div className={styles.content} data-journey="content">
      {children}
    </div>
  );
}
