/**
 * Request builders shared by the form resilience suites (WEB-029).
 *
 * Test-only. Builds the exact `Request` shapes the two write routes receive:
 * a normal JSON body, a body whose `Content-Length` lies, and streamed bodies
 * that are chunked, stall, or break half way. Nothing here touches a database.
 */
export const ORIGIN = "https://yulalab.com";

/** Personal-looking values that must never appear in a response body or a log line. */
export const SECRET_NAME = "SENTINEL-NAME-Zeynep";
export const SECRET_EMAIL = "sentinel-person@example.com";
export const SECRET_MESSAGE = "SENTINEL-MESSAGE-private-details";
export const SECRET_ERROR = "SENTINEL-DRIVER-ERROR-password=hunter2";

export function leadBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: SECRET_NAME,
    email: SECRET_EMAIL,
    intent: "product",
    message: SECRET_MESSAGE,
    locale: "en",
    consent: true,
    website: "",
    ...overrides,
  };
}

export function dsrBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { email: SECRET_EMAIL, requestType: "access", locale: "en", ...overrides };
}

export type Surface = "leads" | "dsr";

export const SURFACES: Record<
  Surface,
  { url: string; limit: number; body: (o?: Record<string, unknown>) => Record<string, unknown> }
> = {
  leads: { url: `${ORIGIN}/api/leads`, limit: 16_384, body: leadBody },
  dsr: { url: `${ORIGIN}/api/data-request`, limit: 2_048, body: dsrBody },
};

async function route(surface: Surface): Promise<(request: Request) => Promise<Response>> {
  const mod =
    surface === "leads"
      ? await import("@/app/api/leads/route")
      : await import("@/app/api/data-request/route");
  return mod.POST;
}

/** A JSON POST from the allowed origin; extra headers win. */
export async function send(
  surface: Surface,
  payload: unknown,
  headers: Record<string, string> = {},
): Promise<Response> {
  const post = await route(surface);
  return post(
    new Request(SURFACES[surface].url, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN, ...headers },
      body: typeof payload === "string" ? payload : JSON.stringify(payload),
    }),
  );
}

/** Same as `send`, but the body is a stream (chunked, no Content-Length unless given). */
export async function sendStream(
  surface: Surface,
  stream: ReadableStream<Uint8Array>,
  headers: Record<string, string> = {},
): Promise<Response> {
  const post = await route(surface);
  return post(
    new Request(SURFACES[surface].url, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN, ...headers },
      body: stream,
      // Node requires this for a streamed request body.
      duplex: "half",
    } as RequestInit),
  );
}

export type StreamProbe = { pulledBytes: number; cancelled: boolean };

/** Emits `total` bytes in `chunkSize` pieces, then closes. Records how much was pulled and whether it was cancelled. */
export function sizedStream(total: number, chunkSize = 1_024): { stream: ReadableStream<Uint8Array>; probe: StreamProbe } {
  const probe: StreamProbe = { pulledBytes: 0, cancelled: false };
  let sent = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= total) {
        controller.close();
        return;
      }
      const size = Math.min(chunkSize, total - sent);
      sent += size;
      probe.pulledBytes += size;
      controller.enqueue(new Uint8Array(size).fill(0x61));
    },
    cancel() {
      probe.cancelled = true;
    },
  }, { highWaterMark: 0 });
  return { stream, probe };
}

/** Sends `prefix`, then never sends or closes anything (a client that stalls). */
export function stalledStream(prefix: string): { stream: ReadableStream<Uint8Array>; probe: StreamProbe } {
  const probe: StreamProbe = { pulledBytes: 0, cancelled: false };
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const bytes = new TextEncoder().encode(prefix);
      probe.pulledBytes += bytes.byteLength;
      controller.enqueue(bytes);
    },
    cancel() {
      probe.cancelled = true;
    },
  });
  return { stream, probe };
}

/** Sends `prefix`, then the connection breaks (the stream errors). */
export function brokenStream(prefix: string): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(prefix));
      controller.error(new Error(`socket hang up ${SECRET_ERROR}`));
    },
  });
}

/** Resolves with the route's outcome, or `"timeout"` if it has not settled in `ms`. */
export async function settleWithin<T>(
  work: Promise<T>,
  ms: number,
): Promise<{ kind: "response"; value: T } | { kind: "threw"; error: unknown } | { kind: "timeout" }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<{ kind: "timeout" }>((resolve) => {
    timer = setTimeout(() => resolve({ kind: "timeout" }), ms);
  });
  try {
    return await Promise.race([work.then((value) => ({ kind: "response" as const, value })), timeout]);
  } catch (error) {
    return { kind: "threw", error };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Every argument of every console call, serialised: what a log shipper would see. */
export function loggedText(...spies: Array<{ mock: { calls: unknown[][] } }>): string {
  return spies
    .flatMap((spy) => spy.mock.calls)
    .map((args) =>
      args
        .map((a) => {
          if (a instanceof Error) return `${a.name}: ${a.message}\n${a.stack ?? ""}`;
          return typeof a === "string" ? a : JSON.stringify(a);
        })
        .join(" "),
    )
    .join("\n");
}
