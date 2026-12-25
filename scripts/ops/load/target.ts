/**
 * YL-076: which address the load tool may send requests to (docs/operations/load-scenarios.md).
 * This computer, or a test address named HERE by a reviewed change; there is no option and no variable for it.
 */
const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Exact host names of separate test installations. Empty: none exists. */
export const TEST_TARGETS: readonly string[] = [];

/** Our public addresses and every provider: refused also when somebody writes one of them into TEST_TARGETS. */
const NEVER = [
  "yulalab.com", "netlify.app", "netlify.com", "sendgrid.com", "sendgrid.net", "supabase.co", "supabase.com", "neon.tech",
  "cloudflare.com", "github.com", "githubusercontent.com", "apple.com", "google.com", "googleapis.com",
] as const;

export class ForbiddenTargetError extends Error {
  constructor(reason: string) {
    super(`load tool: target refused (${reason})`);
    this.name = "ForbiddenTargetError";
  }
}

/** Where the inspector of the run's own Worker listens. Of its answer only the path counts: the computer is this one, whatever it says. */
export function inspectorSocket(port: number, said: string): string {
  const { origin } = allowedTarget(`http://127.0.0.1:${port}`);
  return Object.assign(new URL(origin.replace("http:", "ws:")), { pathname: new URL(said).pathname }).href;
}

/** The address to dial. "localhost" becomes 127.0.0.1, so that no name is ever looked up for a local run. */
export function allowedTarget(address: string, named: readonly string[] = TEST_TARGETS): URL {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    throw new ForbiddenTargetError("not an address");
  }
  const host = url.hostname.toLowerCase().replace(/\.+$/, "");
  if (NEVER.some((name) => host === name || host.endsWith(`.${name}`))) throw new ForbiddenTargetError("public site or provider");
  if (url.username || url.password) throw new ForbiddenTargetError("sign-in data in the address");
  if (url.pathname !== "/" || url.search || url.hash) throw new ForbiddenTargetError("only the origin");
  if (LOCAL.has(url.hostname)) {
    if (url.protocol !== "http:") throw new ForbiddenTargetError("local runs use http");
    if (!(Number(url.port) >= 1024)) throw new ForbiddenTargetError("a local run names its own port");
    if (url.hostname === "localhost") url.hostname = "127.0.0.1";
    return url;
  }
  if (!named.includes(url.hostname)) throw new ForbiddenTargetError("not this computer and not a named test target");
  if (url.protocol !== "https:") throw new ForbiddenTargetError("a test target uses https");
  return url;
}
