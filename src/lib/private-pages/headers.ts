/**
 * The headers of the two private pages. `script` and `style` name what may run: a random key per answer (the routes), or
 * the fingerprints of the page's own text (the ready files on Cloudflare).
 */
export function privatePageHeaders({ script, style, connect }: { script: string; style: string; connect: string }): Record<string, string> {
  return {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "private, no-store, max-age=0",
    pragma: "no-cache",
    expires: "0",
    "referrer-policy": "no-referrer",
    "x-robots-tag": "noindex, nofollow, noarchive",
    "x-content-type-options": "nosniff",
    "cross-origin-resource-policy": "same-origin",
    "content-security-policy": [
      "default-src 'none'",
      `script-src ${script}`,
      `style-src ${style}`,
      `connect-src ${connect}`,
      // The tab icon, which the browser asks for by itself. The pages show no picture.
      "img-src 'self'",
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors 'none'",
      "object-src 'none'",
    ].join("; "),
  };
}
