import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * YL-092: what leaves the Worker of a rehearsal. The mail providers' addresses go to the pretended ones of the run, a
 * loopback address stays as it is, and everything else is refused before a connection is tried.
 */
const PROVIDER = "http://127.0.0.1:4101";
const GOOGLE = "http://127.0.0.1:4102";
const SES = "http://127.0.0.1:4104";
const setting: { env: Record<string, string> } = { env: {} };
vi.mock("cloudflare:workers", () => ({ get env() { return setting.env; } }));

const before = globalThis.fetch;
const asked: { url: string; method: string; body: string; key: string | null }[] = [];
let said: ReturnType<typeof vi.spyOn>;

beforeEach(async () => {
  asked.length = 0;
  setting.env = { LOAD_PROVIDER_URL: PROVIDER, LOAD_GOOGLE_URL: GOOGLE, LOAD_SES_URL: SES };
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    asked.push({ url: request.url, method: request.method, body: await request.text(), key: request.headers.get("authorization") });
    return new Response("ok");
  };
  said = vi.spyOn(console, "log").mockImplementation(() => {});
  vi.resetModules();
  await import("../scripts/ops/load/worker-stage.mjs");
});
afterEach(() => {
  said.mockRestore();
  globalThis.fetch = before;
});

const mail = { method: "POST", body: "made up", headers: { authorization: "made-up" } };

describe("the way out of the rehearsal's Worker", () => {
  it("sends a mail to the pretended provider, whole, however it is asked", async () => {
    const real = "https://api.sendgrid.com/v3/mail/send";
    await fetch(real, mail);
    await fetch(new URL(real), mail);
    await fetch(new Request(real, mail));
    expect(asked).toEqual(Array(3).fill({ url: `${PROVIDER}/v3/mail/send`, method: "POST", body: "made up", key: "made-up" }));
  });

  it("sends both addresses of Google to the pretended one", async () => {
    await fetch("https://oauth2.googleapis.com/token", mail);
    await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", mail);
    expect(asked.map(({ url }) => url)).toEqual([`${GOOGLE}/token`, `${GOOGLE}/gmail/v1/users/me/messages/send`]);
  });

  it("sends the address of Amazon to the pretended one, and no other address of Amazon", async () => {
    await fetch("https://email.eu-central-1.amazonaws.com/v2/email/outbound-emails", mail);
    await expect(fetch("https://email.us-east-1.amazonaws.com/v2/email/outbound-emails", mail)).rejects.toThrow("fetch failed");
    expect(asked.map(({ url }) => url)).toEqual([`${SES}/v2/email/outbound-emails`]);
  });

  it("leaves this computer's own addresses alone", async () => {
    await fetch("http://127.0.0.1:4103/x?y=1");
    expect(asked.map(({ url }) => url)).toEqual(["http://127.0.0.1:4103/x?y=1"]);
  });

  it("refuses everything else and says so without the address", async () => {
    await expect(fetch("https://example.com/secret-path")).rejects.toThrow("fetch failed");
    await expect(fetch(new Request("https://api.sendgrid.com.example.com/"))).rejects.toThrow("fetch failed");
    expect(asked).toEqual([]);
    expect(said.mock.calls).toEqual(Array(2).fill(["stage: an address outside this computer was refused"]));
  });

  it("refuses a provider the run does not pretend", async () => {
    setting.env = {};
    vi.resetModules();
    globalThis.fetch = async () => { throw new Error("asked for real"); };
    await import("../scripts/ops/load/worker-stage.mjs");
    await expect(fetch("https://api.sendgrid.com/v3/mail/send", mail)).rejects.toMatchObject({ cause: { code: "ECONNREFUSED" } });
  });
});
