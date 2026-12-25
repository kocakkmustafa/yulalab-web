import { test } from "@playwright/test";
import { LOCAL_ONLY_BROWSER_ARGS } from "../.github/ci/browser-options";
import { defineLanguageEarlySuite } from "./helpers/language-early-suite";

// The opening keeps the room of the scroll bar free while its card is there (`scrollbar-gutter`), and gives it back to the bar.
// The test tool hides every bar: then nobody takes that room, and on Linux the page grows by 15 px, which no visitor sees.
// So the bar is drawn here as visitors have it, and nothing may move at all.
test.use({ launchOptions: { args: LOCAL_ONLY_BROWSER_ARGS, ignoreDefaultArgs: ["--hide-scrollbars"] } });

// Flag-on build (project `w8-regression`, matched by the `experience*` name). Twin: language-early.spec.ts.
defineLanguageEarlySuite({ name: "3D opening", address: "/tr", scope: "[data-yula-experience]", still: false });
