# Why `src/middleware.ts` keeps its old name (YL-101)

Decided 2026-12-22 for Next 16.5.2, next-intl 4.11.1, `@opennextjs/cloudflare` 1.21.1 (with `@opennextjs/aws` 4.3.1) and `@netlify/plugin-nextjs` 5.16.10.

**Decision:** no move to `proxy.ts`. The old form is deprecated but works on both serving paths. The new form always runs on Node.js, and on Cloudflare that is experimental and not maintained.

This is more than a new name: `middleware.ts` runs on the edge runtime, `proxy.ts` runs on Node.js and cannot be set to anything else.

| Part | Old form, `middleware.ts` (edge) | New form, `proxy.ts` (Node.js) | Source |
| --- | --- | --- | --- |
| Next 16.5.2 | builds, prints a deprecation warning | recommended name; Node.js only | installed package: `dist/build/index.js` (the warning), `dist/docs/messages/middleware-to-proxy.md`: "If your Middleware relies on the Edge runtime, keep using `middleware`" |
| Removal | "will be removed in a future version", no version named | | [Next 16 release post](https://nextjs.org/blog/next-16) |
| next-intl 4.11.1 | works: the import is `next-intl/middleware`, the file name is ours; peer range includes Next 16 | same function, their example uses `proxy.ts` | [next-intl docs](https://next-intl.dev/docs/routing/middleware), installed `package.json` |
| Cloudflare adapter 1.21.1 | the normal path (`createMiddleware`, edge bundle) | build warning: "Node.js middleware support is experimental in cloudflare, and not officially maintained by OpenNext maintainers. Use at your own risk." | installed package: `dist/cli/build/build.js`, `dist/cli/build/open-next/bundle-node-middleware.js`; [adapter docs](https://opennext.js.org/cloudflare): "experimental support since `@opennextjs/cloudflare` 1.20.3" |
| Netlify plugin 5.16.10 | edge function `___netlify-edge-handler-src-middleware` | supported with limits (no C++ addons, no file system), under another function name, `___netlify-edge-handler-node-middleware` | installed package: `dist/build/functions/edge.js`; [Netlify docs](https://docs.netlify.com/build/frameworks/framework-setup-guides/nextjs/overview/) |

An example of the risk: the [adapter's release notes](https://github.com/opennextjs/opennextjs-cloudflare/releases) for 1.20.19 fix a fault, there since 1.20.18, where requests with a `Cookie` header got a 500 from the Node.js form. Our language choice is a cookie.

Not tried here: a build of this site with `proxy.ts`. The decision rests on the adapter's own statement, not on a measured failure.

The same limit holds for `runtime: "nodejs"` inside `middleware.ts`: it takes the same path in the adapter. The build output lists the file as `ƒ Proxy (Middleware)` in either form; that is only Next's new label.

## When a test sends you here

`tests/middleware-form.test.ts` turns red when Next gets a new minor or major version, when Next changes its warning or its advice, or when the adapter drops its "experimental" warning. Then:

1. Read `node_modules/next/dist/docs/messages/middleware-to-proxy.md` and the upgrade guide of the new version. Is `middleware.ts` still built? Is there now an edge option for `proxy.ts`?
2. Read the adapter's release notes and `dist/cli/build/build.js`. Is the Node.js form maintained? For Netlify read `dist/build/functions/edge.js` of the plugin and its limits in the Netlify docs. No test watches the plugin for this question; a new plugin version is stopped by `GENERATOR` in `.github/ci/netlify-contract.py`, so come here then too.
3. **Old form still built, new form still experimental on Cloudflare:** stay. Raise `REVIEWED_NEXT` in the test and the versions at the top of this page.
4. **Old form removed, new form still experimental on Cloudflare:** do not take that Next version yet.
5. **New form maintained on Cloudflare, and still supported on Netlify:** move, as its own change. Known places, found by search on 2026-12-22 (search again for `middleware`):
   - the file name and the function name;
   - `MIDDLEWARE` in `.github/ci/netlify-contract.py` and in `.github/ci/test-netlify-contract.py`;
   - `.github/ci/verify-published-source.py`: path and hash of the approved file; `.github/ci/reviewed/`: a deletion receipt for the old file, a new one for the new file; `.github/ci/test-pins.py` uses `src/proxy.ts` as its example of a file without a receipt;
   - tests that import `@/middleware`, and those that read the file by path: `tests/cloudflare-answer-rules.test.ts`, `tests/health-routes.test.ts`, `tests/privacy-rights-copy.test.tsx`; `tests/middleware-form.test.ts` itself;
   - `scripts/cloudflare-ready-check.mjs`, if the adapter's output path changes.

   Every address, redirect, cookie, header and the matcher stay the same. Compare old and new with `tests/fixtures/url-matrix.ts`, `tests/own-origin-redirect.test.ts` and `scripts/cloudflare-headers-check.mjs`, on both serving paths.
