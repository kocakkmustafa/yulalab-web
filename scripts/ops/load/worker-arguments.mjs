/**
 * YL-092: how worker-site.mjs starts `wrangler dev`. Wrangler puts the address the Worker sees together by itself and writes
 * it over every header that names the visitor's address, `Origin` too. Visitors come over https; without `--upstream-protocol`
 * the Worker is told http, and the origin check of the forms refuses every browser.
 */
export const devArguments = ({ port, inspectorPort, state, config }) => [
  "dev", "--local", "--ip", "127.0.0.1", "--port", String(port), "--upstream-protocol", "https",
  "--inspector-port", String(inspectorPort), "--persist-to", state, "--show-interactive-dev-session=false", "--config", config,
];
