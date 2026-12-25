import { defineLanguageEarlySuite } from "./helpers/language-early-suite";

// Flag-on build (project `w8-regression`, matched by the `experience*` name). Twin: language-early.spec.ts.
defineLanguageEarlySuite({ name: "3D opening", address: "/tr", scope: "[data-yula-experience]", still: false });
