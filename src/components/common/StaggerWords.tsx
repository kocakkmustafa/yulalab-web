"use client";

import { createElement, Fragment, type ElementType } from "react";
import { useReveal } from "./useReveal";

type Props = {
  text: string;
  delay?: number;
  stagger?: number;
  className?: string;
  as?: ElementType;
};

export function StaggerWords({
  text,
  delay = 0,
  stagger = 40,
  className = "",
  as: Tag = "span",
}: Props) {
  const { ref, ready, seen } = useReveal({ threshold: 0.2, rootMargin: "0px", skipInView: true });

  const words = text.split(" ");

  return createElement(
    Tag,
    { ref, className },
    words.map((word, i) => (
      // The space stands between the words, not in them: a word that fills the line would push it to a line of its own.
      <Fragment key={i}>
        <span
          className={`word${ready ? " is-ready" : ""}${seen ? " is-in" : ""}`}
          style={{
            transitionDelay: `${delay + i * stagger}ms`,
            // First-paint entrance (globals.css `.word:not(.is-ready)`) uses the same stagger.
            animationDelay: `${delay + i * stagger}ms`,
          }}
        >
          {word}
        </span>
        {i < words.length - 1 ? " " : ""}
      </Fragment>
    )),
  );
}
