import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BODY_READ_TIMEOUT_MS, BOUNDED_READ_STATUS, readBounded } from "@/server/http";

const enc = new TextEncoder();

function streamRequest(stream: ReadableStream<Uint8Array>): Request {
  return new Request("https://yulalab.com/api/x", {
    method: "POST",
    body: stream,
    // @ts-expect-error duplex is required by undici for stream bodies
    duplex: "half",
  });
}

function stalled(prefix: string) {
  const state = { cancelled: false };
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(enc.encode(prefix));
    },
    cancel() {
      state.cancelled = true;
    },
  });
  return { stream, state };
}

function erroring() {
  let sent = false;
  return new ReadableStream<Uint8Array>({
    pull(c) {
      if (!sent) {
        sent = true;
        c.enqueue(enc.encode("{"));
        return;
      }
      c.error(new Error("secret@example.com boom"));
    },
  });
}

describe("readBounded", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("returns the text for a body under the cap", async () => {
    const r = await readBounded(new Request("https://x.test", { method: "POST", body: "hello" }), 100);
    expect(r).toEqual({ ok: true, text: "hello" });
  });

  it("reports too_large and cancels the stream past the cap", async () => {
    const { stream, state } = stalled("x".repeat(50));
    const r = await readBounded(streamRequest(stream), 10);
    expect(r).toEqual({ ok: false, reason: "too_large" });
    expect(state.cancelled).toBe(true);
  });

  it("gives up on a stalled client after the time budget and cancels", async () => {
    const { stream, state } = stalled('{"a"');
    const pending = readBounded(streamRequest(stream), 1000);
    await vi.advanceTimersByTimeAsync(BODY_READ_TIMEOUT_MS + 1);
    expect(await pending).toEqual({ ok: false, reason: "timeout" });
    expect(state.cancelled).toBe(true);
  });

  it("turns a mid-body stream error into stream_error without leaking its text", async () => {
    const r = await readBounded(streamRequest(erroring()), 1000);
    expect(r).toEqual({ ok: false, reason: "stream_error" });
    expect(JSON.stringify(r)).not.toContain("secret");
  });

  it("maps every failure to a fixed 4xx", () => {
    expect(BOUNDED_READ_STATUS).toEqual({ too_large: 413, timeout: 408, stream_error: 400 });
  });
});
