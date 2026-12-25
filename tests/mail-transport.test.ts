import "./helpers/sender-sendgrid";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { setTemplateIdOverrides, templateFor } from "@/server/mail-templates";
import { FAKE_TEMPLATE_IDS, installFakeTemplateIds } from "./helpers/fake-template-ids";
import {
  deliverableEventTypes,
  mailTransport,
  missingTemplates,
  sendgridTransport,
  type MailMessage,
} from "@/server/mail";
import {
  APPROVED_MAIL_IDENTITY,
  MAIL_IDENTITY_ENV,
  type MailIdentity,
} from "@/server/mail-identity";
import {
  DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV,
  DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV,
  DATA_REQUEST_TOKEN_PREVIOUS_KEY_ID_ENV,
  DATA_REQUEST_TOKEN_PREVIOUS_SECRET_ENV,
} from "@/server/data-request-token";

const message: MailMessage = {
  outboxId: "11111111-1111-1111-1111-111111111111",
  eventType: "lead_internal_route",
  to: "ada@example.com",
  locale: "tr",
  displayLocale: null,
  data: { receiptId: "YL-1", route: "studio", intent: "studio" },
};

installFakeTemplateIds();

const IDENTITY: MailIdentity = {
  fromEmail: "yula@yulalab.com",
  fromName: "Yula Lab",
  replyToEmail: "yula@yulalab.com",
};

const TEMPLATE_IDS = FAKE_TEMPLATE_IDS;

function respondWith(status: number, body = "") {
  return vi.fn(async () => new Response(body, { status })) as unknown as typeof fetch;
}

function configureIdentity({ internal = false }: { internal?: boolean } = {}) {
  process.env[MAIL_IDENTITY_ENV.fromEmail] = APPROVED_MAIL_IDENTITY.fromEmail;
  process.env[MAIL_IDENTITY_ENV.fromName] = APPROVED_MAIL_IDENTITY.fromName;
  process.env[MAIL_IDENTITY_ENV.replyToEmail] = APPROVED_MAIL_IDENTITY.replyToEmail;
  if (internal) {
    process.env[MAIL_IDENTITY_ENV.internalAddress] = APPROVED_MAIL_IDENTITY.internalAddress;
  }
}

function configureTemplates() {
  for (const [key, value] of Object.entries(TEMPLATE_IDS)) process.env[key] = value;
}

beforeEach(() => {
  for (const key of [
    "LEADS_ENABLED",
    "SENDGRID_API_KEY",
    "MAIL_FROM",
    "LEADS_INTERNAL_ADDRESS",
    ...Object.values(MAIL_IDENTITY_ENV),
    ...Object.keys(TEMPLATE_IDS),
    DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV,
    DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV,
    DATA_REQUEST_TOKEN_PREVIOUS_KEY_ID_ENV,
    DATA_REQUEST_TOKEN_PREVIOUS_SECRET_ENV,
  ]) {
    delete process.env[key];
  }
});

describe("the provider call", () => {
  it("throws on a rejection instead of counting as delivered", async () => {
    configureTemplates();
    const transport = sendgridTransport("SG.key", IDENTITY, respondWith(429));
    await expect(transport.send(message)).rejects.toThrow(/429/);
  });

  it("keeps provider, identity and capability values out of the error", async () => {
    configureTemplates();
    const verificationUrl = `https://yulalab.com/tr/data-request/verify#token=${"ca".repeat(52)}`;
    const transport = sendgridTransport(
      "SG.super-secret",
      IDENTITY,
      respondWith(
        400,
        JSON.stringify({
          errors: [{ message: `bad address ada@example.com at ${verificationUrl}` }],
        }),
      ),
    );
    const error = await transport.send({
      ...message,
      eventType: "data_request_verification",
      data: { requestType: "access", verificationUrl },
    }).catch((caught: Error) => caught);
    expect(String(error)).not.toContain("SG.super-secret");
    expect(String(error)).not.toContain("ada@example.com");
    expect(String(error)).not.toContain(verificationUrl);
    expect(String(error)).not.toContain(IDENTITY.fromEmail);
    expect(String(error)).not.toContain(IDENTITY.fromName);
    expect(String(error)).not.toContain(IDENTITY.replyToEmail);
    expect(String(error)).not.toContain(
      TEMPLATE_IDS.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_TR,
    );
  });

  it("uses the structured identity and personalization-scoped dynamic data", async () => {
    configureTemplates();
    const fetchImpl = respondWith(202);
    await sendgridTransport("SG.key", IDENTITY, fetchImpl).send(message);
    const [, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    const body = JSON.parse((init as RequestInit).body as string);

    expect(body.personalizations[0].to[0].email).toBe("ada@example.com");
    expect(body.from).toEqual({ email: "yula@yulalab.com", name: "Yula Lab" });
    expect(body.reply_to).toEqual({ email: "yula@yulalab.com" });
    expect(body).not.toHaveProperty("reply_to_list");
    expect(body.personalizations[0].dynamic_template_data).toEqual({
      receiptId: "YL-1",
      route: "studio",
      intent: "studio",
    });
    expect(body).not.toHaveProperty("dynamic_template_data");
    expect(body.tracking_settings).toEqual({
      click_tracking: { enable: false, enable_text: false },
      open_tracking: { enable: false },
    });
    expect(body.personalizations[0].custom_args).toEqual({
      yulalab_outbox_id: message.outboxId,
    });
  });

  it("allowlists dynamic data and keeps recipient PII only in the to envelope", async () => {
    configureTemplates();
    const fetchImpl = respondWith(202);
    const recipient = "recipient-canary@example.net";
    await sendgridTransport("SG.key", IDENTITY, fetchImpl).send({
      ...message,
      to: recipient,
      data: {
        receiptId: "YL-ALLOW",
        route: "studio",
        intent: "studio",
        locale: "tr",
        name: "name-canary",
        email: recipient,
        company: "company-canary",
        message: "message-canary",
        productSlug: "product-canary",
      },
    });

    const [, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    const body = JSON.parse((init as RequestInit).body as string);
    expect(body.personalizations[0].dynamic_template_data).toEqual({
      receiptId: "YL-ALLOW",
      route: "studio",
      intent: "studio",
    });
    const withoutEnvelope = structuredClone(body);
    delete withoutEnvelope.personalizations[0].to;
    expect(JSON.stringify(withoutEnvelope)).not.toContain(recipient);
    for (const canary of [
      "name-canary",
      "company-canary",
      "message-canary",
      "product-canary",
    ]) {
      expect(JSON.stringify(body)).not.toContain(canary);
    }
  });
});

describe("which transport this deployment gets", () => {
  it("is unconfigured with no credentials", () => {
    expect(mailTransport().configured).toBe(false);
  });

  it("stays configured for accepted work when new intake is closed", () => {
    process.env.SENDGRID_API_KEY = "SG.key";
    configureIdentity();
    expect(mailTransport().configured).toBe(true);
  });

  it("is unconfigured with a key but no canonical identity", () => {
    process.env.LEADS_ENABLED = "1";
    process.env.SENDGRID_API_KEY = "SG.key";
    expect(mailTransport().configured).toBe(false);
  });

  it("does not accept the two legacy identity keys as fallback", () => {
    process.env.SENDGRID_API_KEY = "SG.key";
    process.env.MAIL_FROM = "yula@yulalab.com";
    process.env.LEADS_INTERNAL_ADDRESS = "yula@yulalab.com";
    expect(mailTransport().configured).toBe(false);
  });

  it("is configured once the base identity is, and names missing templates", () => {
    process.env.LEADS_ENABLED = "1";
    process.env.SENDGRID_API_KEY = "SG.key";
    configureIdentity();
    expect(mailTransport().configured).toBe(true);
    expect(missingTemplates()).toEqual([
      DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV,
      DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV,
    ]);
  });

  it("holds the internal route back until its template exists, without stopping verification mail", () => {
    process.env.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_TR =
      TEMPLATE_IDS.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_TR;
    process.env.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_EN =
      TEMPLATE_IDS.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_EN;
    process.env[DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV] = "2026-08-current";
    process.env[DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV] =
      "test-only-current-data-request-secret-32-bytes";
    expect(deliverableEventTypes()).toEqual(["data_request_verification"]);

    process.env[MAIL_IDENTITY_ENV.internalAddress] = APPROVED_MAIL_IDENTITY.internalAddress;
    expect(missingTemplates()).toEqual(["SENDGRID_TEMPLATE_LEAD_INTERNAL_ROUTE_TR"]);
    expect(deliverableEventTypes()).toEqual(["data_request_verification"]);

    process.env.SENDGRID_TEMPLATE_LEAD_INTERNAL_ROUTE_TR =
      TEMPLATE_IDS.SENDGRID_TEMPLATE_LEAD_INTERNAL_ROUTE_TR;
    expect(missingTemplates()).toEqual([]);
    expect(deliverableEventTypes()).toEqual(["lead_internal_route", "data_request_verification"]);
  });

  it("knows no lead receipt type: a person is never mailed from the lead form (WEB-059 P4)", () => {
    configureTemplates();
    process.env[DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV] = "2026-08-current";
    process.env[DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV] =
      "test-only-current-data-request-secret-32-bytes";
    process.env[MAIL_IDENTITY_ENV.internalAddress] = APPROVED_MAIL_IDENTITY.internalAddress;
    expect(deliverableEventTypes() as string[]).not.toContain("lead_receipt");
    expect(missingTemplates().join(" ")).not.toMatch(/RECEIPT/);
  });

  it("keeps verification deliverable and the internal route held back when the internal address is invalid", () => {
    process.env.SENDGRID_TEMPLATE_LEAD_INTERNAL_ROUTE_TR =
      TEMPLATE_IDS.SENDGRID_TEMPLATE_LEAD_INTERNAL_ROUTE_TR;
    process.env.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_TR =
      TEMPLATE_IDS.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_TR;
    process.env.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_EN =
      TEMPLATE_IDS.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_EN;
    process.env[DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV] = "2026-08-current";
    process.env[DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV] =
      "test-only-current-data-request-secret-32-bytes";
    process.env[MAIL_IDENTITY_ENV.internalAddress] = "other@yulalab.com";

    expect(deliverableEventTypes()).toEqual(["data_request_verification"]);
  });

  it("requires the server-only token secret and both verification templates", () => {
    process.env.LEADS_ENABLED = "1";
    process.env.SENDGRID_API_KEY = "SG.key";
    configureIdentity();
    expect(deliverableEventTypes()).not.toContain("data_request_verification");
    process.env[DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV] = "2026-08-current";
    process.env[DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV] = "test-only-current-data-request-secret-32-bytes";
    process.env.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_TR =
      TEMPLATE_IDS.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_TR;
    process.env.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_EN =
      TEMPLATE_IDS.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_EN;
    expect(deliverableEventTypes()).toContain("data_request_verification");
  });

  it("reports a non-canonical template id as invalid configuration", () => {
    configureTemplates();
    process.env[MAIL_IDENTITY_ENV.internalAddress] = APPROVED_MAIL_IDENTITY.internalAddress;
    process.env.SENDGRID_TEMPLATE_LEAD_INTERNAL_ROUTE_TR = "d-other";

    expect(deliverableEventTypes()).not.toContain("lead_internal_route");
    expect(missingTemplates()).toContain("INVALID_SENDGRID_TEMPLATE_LEAD_INTERNAL_ROUTE_TR");
  });

  it("reports a structurally invalid token key id in drain diagnostics", () => {
    configureTemplates();
    process.env[DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV] = "invalid key id";
    process.env[DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV] =
      "test-only-current-data-request-secret-32-bytes";

    expect(missingTemplates()).toEqual(["DATA_REQUEST_TOKEN_KEYRING"]);
  });

  it("reports colliding current and previous token key ids in drain diagnostics", () => {
    configureTemplates();
    process.env[DATA_REQUEST_TOKEN_CURRENT_KEY_ID_ENV] = "2026-08-current";
    process.env[DATA_REQUEST_TOKEN_CURRENT_SECRET_ENV] =
      "test-only-current-data-request-secret-32-bytes";
    process.env[DATA_REQUEST_TOKEN_PREVIOUS_KEY_ID_ENV] = "2026-08-current";
    process.env[DATA_REQUEST_TOKEN_PREVIOUS_SECRET_ENV] =
      "test-only-previous-data-request-secret-32-bytes";

    expect(missingTemplates()).toEqual(["DATA_REQUEST_TOKEN_KEYRING"]);
  });
});

describe("a provider that stops responding", () => {
  it("gives up instead of holding the row's transaction open", async () => {
    configureTemplates();
    const hangs = ((_url: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      })) as unknown as typeof fetch;
    const transport = sendgridTransport("SG.key", IDENTITY, hangs, 20);
    await expect(transport.send(message)).rejects.toThrow();
  });
});

describe("the request itself", () => {
  it("authenticates, because an unauthenticated send burns every retry", async () => {
    configureTemplates();
    const fetchImpl = respondWith(202);
    await sendgridTransport("SG.key", IDENTITY, fetchImpl).send(message);
    const [, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    const headers = (init as RequestInit).headers as Record<string, string>;
    expect(headers.authorization).toBe("Bearer SG.key");
  });

  it.each([
    ["lead_internal_route", "tr", TEMPLATE_IDS.SENDGRID_TEMPLATE_LEAD_INTERNAL_ROUTE_TR],
    [
      "data_request_verification",
      "tr",
      TEMPLATE_IDS.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_TR,
    ],
    [
      "data_request_verification",
      "en",
      TEMPLATE_IDS.SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_EN,
    ],
  ] as const)("uses the exact %s/%s template", async (eventType, locale, expected) => {
    configureTemplates();
    const fetchImpl = respondWith(202);
    const data = eventType === "lead_internal_route"
      ? { receiptId: "YL-1", route: "studio", intent: "studio" }
      : {
          requestType: "access",
          verificationUrl: `https://yulalab.com/${locale}/data-request/verify#token=${"ab".repeat(52)}`,
        };
    await sendgridTransport("SG.key", IDENTITY, fetchImpl).send({
      ...message,
      eventType,
      locale,
      data,
    });
    const [, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    const body = JSON.parse((init as RequestInit).body as string);
    expect(body.template_id).toBe(expected);
    expect(body.tracking_settings).toEqual({
      click_tracking: { enable: false, enable_text: false },
      open_tracking: { enable: false },
    });
  });
});

describe("fake template ids (WEB-212)", () => {
  const FAKE_IDS = {
    SENDGRID_TEMPLATE_LEAD_INTERNAL_ROUTE_TR: "d-fake-lead-tr",
    SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_TR: "d-fake-dsr-tr",
    SENDGRID_TEMPLATE_DATA_REQUEST_VERIFICATION_EN: "d-fake-dsr-en",
  } as const;

  // Back to the file-wide fake ids (not to the pinned ones) after each test.
  afterEach(() => installFakeTemplateIds());

  it("sends the injected fake id, not the pinned one", async () => {
    setTemplateIdOverrides(FAKE_IDS);
    for (const [key, value] of Object.entries(FAKE_IDS)) process.env[key] = value;
    const fetchImpl = respondWith(202);
    await sendgridTransport("SG.key", IDENTITY, fetchImpl).send(message);
    const [, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    const body = JSON.parse((init as RequestInit).body as string);
    expect(body.template_id).toBe("d-fake-lead-tr");
  });

  it("still rejects an env value that differs from the injected id", () => {
    setTemplateIdOverrides(FAKE_IDS);
    configureTemplates(); // the file-wide fake ids, not the injected ones
    process.env[MAIL_IDENTITY_ENV.internalAddress] = APPROVED_MAIL_IDENTITY.internalAddress;
    expect(missingTemplates()).toContain("INVALID_SENDGRID_TEMPLATE_LEAD_INTERNAL_ROUTE_TR");
  });

  it.each([["empty", ""], ["whitespace-only", "   "]])(
    "does not accept an %s override as a template id",
    (_name, blank) => {
      const key = "SENDGRID_TEMPLATE_LEAD_INTERNAL_ROUTE_TR";
      setTemplateIdOverrides({ ...FAKE_IDS, [key]: blank });
      configureTemplates();
      process.env[key] = blank; // would have matched a blank override
      process.env[MAIL_IDENTITY_ENV.internalAddress] = APPROVED_MAIL_IDENTITY.internalAddress;
      expect(() => templateFor("lead_internal_route", "tr")).toThrow(
        "mail template configuration is invalid",
      );
      expect(missingTemplates().join(" ")).toContain(key);
    },
  );

  it("falls back to the pinned production ids once the override is cleared", async () => {
    // The pinned ids are read from the source so no real provider id is copied
    // into a fixture; they must still be well-formed and differ from every fake.
    const catalog = readFileSync(
      path.resolve(import.meta.dirname, "../src/server/mail-templates.ts"),
      "utf8",
    );
    const pinned = Object.fromEntries(
      [...catalog.matchAll(/envKey: "(\w+)",\s+templateId: "(d-[0-9a-f]{32})"/g)].map(
        (match) => [match[1], match[2]],
      ),
    );
    expect(Object.keys(pinned).sort()).toEqual(Object.keys(FAKE_TEMPLATE_IDS).sort());
    setTemplateIdOverrides(FAKE_IDS);
    setTemplateIdOverrides(undefined);
    for (const [key, value] of Object.entries(pinned)) process.env[key] = value;
    const fetchImpl = respondWith(202);
    await sendgridTransport("SG.key", IDENTITY, fetchImpl).send(message);
    const [, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    const body = JSON.parse((init as RequestInit).body as string);
    expect(body.template_id).toBe(pinned.SENDGRID_TEMPLATE_LEAD_INTERNAL_ROUTE_TR);
    expect(Object.values(FAKE_TEMPLATE_IDS)).not.toContain(body.template_id);
  });
});
