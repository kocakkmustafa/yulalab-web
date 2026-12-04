# SBOM: production dependencies (WEB-051)

Flat software bill of materials for the production dependencies of this site: 134 package versions (name, version, declared license). Generated 2026-12-04 from `pnpm licenses list --json --prod` on the tree of `origin/main` 4439b5d6 (package.json and pnpm-lock.yaml unchanged by this change). It is a plain list: no hashes, no package URLs, no dependency graph.

Limits (read before relying on it):
- The command only sees packages installed on the machine it ran on (macOS, darwin-arm64). The optional platform binaries that the Linux build on Netlify installs instead (linux variants of sharp, sharp-libvips, @swc/core, @next/swc, and similar) are NOT in this list and were not scanned (linux ikilisi taranmadı).
- "Production" here means what pnpm treats as `dependencies` in package.json; some entries are tools (for example typescript, @playwright/test) that package.json lists as dependencies.
- Licenses are the ones the packages declare in their own metadata. Nothing was checked against the package's license file.
- Development-only packages are not in this list; see `WEB-051-inventory-report.md`.

Attribution-bearing entries are in the repository-root `NOTICE`: `@img/sharp-libvips-darwin-arm64` (LGPL-3.0-or-later) and `caniuse-lite` (CC-BY-4.0).

| Package | Version | License |
|---|---|---|
| @babel/runtime | 7.29.7 | MIT |
| @dimforge/rapier3d-compat | 0.12.0 | Apache-2.0 |
| @formatjs/fast-memoize | 3.1.4 | MIT |
| @formatjs/icu-messageformat-parser | 3.5.7 | MIT |
| @formatjs/icu-skeleton-parser | 2.1.7 | MIT |
| @formatjs/intl-localematcher | 0.8.6 | MIT |
| @img/colour | 1.1.0 | MIT |
| @img/sharp-darwin-arm64 | 0.35.5 | Apache-2.0 |
| @img/sharp-libvips-darwin-arm64 | 1.3.4 | LGPL-3.0-or-later |
| @mediapipe/tasks-vision | 0.10.17 | Apache-2.0 |
| @monogrid/gainmap-js | 3.4.0 | MIT |
| @next/env | 15.5.29 | MIT |
| @next/swc-darwin-arm64 | 15.5.29 | MIT |
| @parcel/watcher | 2.5.6 | MIT |
| @parcel/watcher-darwin-arm64 | 2.5.6 | MIT |
| @playwright/test | 1.62.1 | Apache-2.0 |
| @react-three/drei | 10.7.8 | MIT |
| @react-three/fiber | 9.7.0 | MIT |
| @schummar/icu-type-parser | 1.21.5 | MIT |
| @swc/core | 1.15.33 | Apache-2.0 |
| @swc/core-darwin-arm64 | 1.15.33 | Apache-2.0 AND MIT |
| @swc/counter | 0.1.3 | Apache-2.0 |
| @swc/helpers | 0.5.15 | Apache-2.0 |
| @swc/types | 0.1.26 | Apache-2.0 |
| @tweenjs/tween.js | 23.1.3 | MIT |
| @types/draco3d | 1.4.10 | MIT |
| @types/node | 22.19.18 | MIT |
| @types/offscreencanvas | 2019.7.3 | MIT |
| @types/react | 19.2.14 | MIT |
| @types/react-reconciler | 0.28.9 | MIT |
| @types/stats.js | 0.17.4 | MIT |
| @types/three | 0.183.1 | MIT |
| @types/webxr | 0.5.24 | MIT |
| @use-gesture/core | 10.3.1 | MIT |
| @use-gesture/react | 10.3.1 | MIT |
| @vercel/analytics | 2.0.1 | MIT |
| @webgpu/types | 0.1.72 | BSD-3-Clause |
| altcha-lib | 2.10.0 | MIT |
| base64-js | 1.5.1 | MIT |
| bidi-js | 1.0.3 | MIT |
| buffer | 6.0.3 | MIT |
| camera-controls | 3.1.2 | MIT |
| caniuse-lite | 1.0.30001810 | CC-BY-4.0 |
| client-only | 0.0.1 | MIT |
| cross-env | 7.0.3 | MIT |
| cross-spawn | 7.1.2 | MIT |
| csstype | 3.2.3 | MIT |
| detect-gpu | 5.0.70 | MIT |
| detect-libc | 2.1.2 | Apache-2.0 |
| draco3d | 1.5.7 | Apache-2.0 |
| fflate | 0.6.11 | MIT |
| fflate | 0.8.3 | MIT |
| framer-motion | 11.18.2 | MIT |
| fsevents | 2.3.2 | MIT |
| glsl-noise | 0.0.0 | MIT |
| hls.js | 1.7.1 | Apache-2.0 |
| icu-minify | 4.11.1 | MIT |
| ieee754 | 1.2.1 | BSD-3-Clause |
| immediate | 3.0.6 | MIT |
| intl-messageformat | 11.2.4 | BSD-3-Clause |
| is-extglob | 2.1.1 | MIT |
| is-glob | 4.0.3 | MIT |
| is-promise | 2.2.2 | MIT |
| isexe | 2.0.0 | ISC |
| its-fine | 2.0.0 | MIT |
| lenis | 1.3.27 | MIT |
| lie | 3.3.0 | MIT |
| lucide-react | 0.468.0 | ISC |
| maath | 0.10.8 | MIT |
| meshline | 3.3.1 | MIT |
| meshoptimizer | 1.0.1 | MIT |
| motion-dom | 11.18.1 | MIT |
| motion-utils | 11.18.1 | MIT |
| nanoid | 3.3.18 | MIT |
| negotiator | 1.0.0 | MIT |
| next | 15.5.29 | MIT |
| next-intl | 4.11.1 | MIT |
| next-intl-swc-plugin-extractor | 4.11.1 | MIT |
| node-addon-api | 7.1.1 | MIT |
| path-key | 3.1.1 | MIT |
| pg | 8.23.0 | MIT |
| pg-cloudflare | 1.4.0 | MIT |
| pg-connection-string | 2.14.0 | MIT |
| pg-int8 | 1.0.1 | ISC |
| pg-pool | 3.14.0 | MIT |
| pg-protocol | 1.16.0 | MIT |
| pg-types | 2.2.0 | MIT |
| pgpass | 1.0.5 | MIT |
| picocolors | 1.1.1 | ISC |
| picomatch | 4.0.4 | MIT |
| playwright | 1.62.1 | Apache-2.0 |
| playwright-core | 1.62.1 | Apache-2.0 |
| po-parser | 2.1.1 | MIT |
| postcss | 8.5.26 | MIT |
| postgres-array | 2.0.0 | MIT |
| postgres-bytea | 1.0.1 | MIT |
| postgres-date | 1.0.7 | MIT |
| postgres-interval | 1.2.0 | MIT |
| potpack | 1.0.2 | ISC |
| promise-worker-transferable | 1.0.4 | Apache-2.0 |
| react | 19.2.6 | MIT |
| react-dom | 19.2.6 | MIT |
| react-use-measure | 2.1.7 | MIT |
| require-from-string | 2.0.2 | MIT |
| scheduler | 0.27.0 | MIT |
| semver | 7.8.5 | ISC |
| sharp | 0.35.5 | Apache-2.0 |
| shebang-command | 2.0.0 | MIT |
| shebang-regex | 3.0.0 | MIT |
| source-map-js | 1.2.2 | BSD-3-Clause |
| split2 | 4.2.0 | ISC |
| stats-gl | 2.4.2 | MIT |
| stats.js | 0.17.0 | MIT |
| styled-jsx | 5.1.6 | MIT |
| suspend-react | 0.1.3 | MIT |
| three | 0.185.1 | MIT |
| three-mesh-bvh | 0.8.3 | MIT |
| three-stdlib | 2.36.1 | MIT |
| troika-three-text | 0.52.5 | MIT |
| troika-three-utils | 0.52.5 | MIT |
| troika-worker-utils | 0.52.0 | MIT |
| tslib | 2.8.1 | 0BSD |
| tunnel-rat | 0.1.2 | MIT |
| typescript | 5.9.3 | Apache-2.0 |
| undici-types | 6.21.0 | MIT |
| use-intl | 4.11.1 | MIT |
| use-sync-external-store | 1.6.0 | MIT |
| utility-types | 3.11.0 | MIT |
| webgl-constants | 1.1.1 | MIT |
| webgl-sdf-generator | 1.1.1 | MIT |
| which | 2.0.2 | ISC |
| xtend | 4.0.2 | MIT |
| zustand | 4.5.7 | MIT |
| zustand | 5.0.15 | MIT |
