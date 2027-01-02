import { defineConfig, devices } from "@playwright/test";
import base from "../playwright.config";

// For e2e/held-press.probe.ts alone, run on request. It is read there why it is in no required run.
export default defineConfig({
  ...base,
  testDir: ".",
  projects: [{ name: "held-press", use: { ...devices["Desktop Chrome"] }, testMatch: /held-press\.probe\.ts$/ }],
  webServer: { ...(base.webServer as object), cwd: ".." } as typeof base.webServer,
});
