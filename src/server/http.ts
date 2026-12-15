/** Wall-clock budget for reading one request body. A client that goes quiet is cut off. */
export const BODY_READ_TIMEOUT_MS = 5_000;

export type BoundedRead =
  | { ok: true; text: string }
  | { ok: false; reason: "too_large" | "timeout" | "stream_error" };

/** Fixed 4xx status per failure; no body text, no personal data. */
export const BOUNDED_READ_STATUS = {
  too_large: 413,
  timeout: 408,
  stream_error: 400,
} as const;

/**
 * Reads a request body, stopping the moment it exceeds the cap.
 *
 * Extracted from the events route because the leads route re-made the bug it
 * was written for: checking `content-length` first only helps when the header
 * exists — `Number(null)` is 0 and `Number("abc")` is NaN, so a chunked or
 * header-less POST skips the check and the whole body is drained. Measured on
 * /api/leads before this: 8 MB pulled for a 16 KB cap.
 *
 * Reading incrementally and cancelling makes the bound true regardless of
 * what the client declares. Byte length, not string length: the cap is in
 * bytes and 2 000 multi-byte characters are ~4 KB.
 */
export async function readBounded(
  request: Request,
  maxBytes: number,
  timeoutMs: number = BODY_READ_TIMEOUT_MS,
): Promise<BoundedRead> {
  const body = request.body;
  if (!body) {
    try {
      const text = await request.text();
      return Buffer.byteLength(text, "utf8") > maxBytes
        ? { ok: false, reason: "too_large" }
        : { ok: true, text };
    } catch {
      return { ok: false, reason: "stream_error" };
    }
  }

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), timeoutMs);
  });
  try {
    for (;;) {
      const next = await Promise.race([reader.read(), expired]);
      if (next === "timeout") {
        reader.cancel().catch(() => {});
        return { ok: false, reason: "timeout" };
      }
      if (next.done) break;
      total += next.value.byteLength;
      if (total > maxBytes) {
        reader.cancel().catch(() => {});
        return { ok: false, reason: "too_large" };
      }
      chunks.push(next.value);
    }
  } catch {
    return { ok: false, reason: "stream_error" };
  } finally {
    clearTimeout(timer);
  }
  return { ok: true, text: Buffer.concat(chunks).toString("utf8") };
}
