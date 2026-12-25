import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  DataRequestTokenConfigurationError,
  dataRequestTokenForRow,
  dataRequestTokenKeyForId,
  dataRequestTokenKeyring,
  dataRequestTokenKeyringMissing,
  dataRequestVerificationUrl,
  openDataRequestLink,
  sealDataRequestLink,
  deriveDataRequestToken,
  deriveFirstDataRequestToken,
  hashDataRequestToken,
  isDataRequestToken,
  tokenHashMatches,
} from "@/server/data-request-token";

const SECRET_A = "a".repeat(32);
const SECRET_B = "b".repeat(40);
const REQUEST_ID = "11111111-2222-4333-8444-555555555555";
const EMAIL = "ada@example.test";

function env(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    DATA_REQUEST_TOKEN_CURRENT_KEY_ID: "k1",
    DATA_REQUEST_TOKEN_CURRENT_SECRET: SECRET_A,
    ...extra,
  } as unknown as NodeJS.ProcessEnv;
}

describe("data-request token keyring", () => {
  it("reads the current key and indexes it by id", () => {
    const ring = dataRequestTokenKeyring(env());
    expect(ring.current).toEqual({ id: "k1", secret: SECRET_A });
    expect(ring.previous).toBeUndefined();
    expect([...ring.byId.keys()]).toEqual(["k1"]);
  });

  it("adds a previous key so tokens signed before a rotation still resolve", () => {
    const ring = dataRequestTokenKeyring(
      env({
        DATA_REQUEST_TOKEN_PREVIOUS_KEY_ID: "k0",
        DATA_REQUEST_TOKEN_PREVIOUS_SECRET: SECRET_B,
      }),
    );
    expect(ring.previous?.id).toBe("k0");
    expect(ring.byId.get("k0")?.secret).toBe(SECRET_B);
    expect(dataRequestTokenKeyForId("k0", env({
      DATA_REQUEST_TOKEN_PREVIOUS_KEY_ID: "k0",
      DATA_REQUEST_TOKEN_PREVIOUS_SECRET: SECRET_B,
    }))?.id).toBe("k0");
  });

  it.each([
    ["no current key", {}],
    ["short secret", { DATA_REQUEST_TOKEN_CURRENT_SECRET: "short" }],
    ["unsafe key id", { DATA_REQUEST_TOKEN_CURRENT_KEY_ID: "Bad Id!" }],
    ["id without secret", { DATA_REQUEST_TOKEN_CURRENT_SECRET: "" }],
    [
      "previous reusing the current id",
      { DATA_REQUEST_TOKEN_PREVIOUS_KEY_ID: "k1", DATA_REQUEST_TOKEN_PREVIOUS_SECRET: SECRET_B },
    ],
  ])("refuses an unsafe keyring: %s", (_name, patch) => {
    const base = _name === "no current key" ? ({} as NodeJS.ProcessEnv) : env(patch);
    expect(() => dataRequestTokenKeyring(base)).toThrow(DataRequestTokenConfigurationError);
  });

  it("returns undefined instead of throwing when looking up a key in a broken keyring", () => {
    expect(dataRequestTokenKeyForId("k1", {} as NodeJS.ProcessEnv)).toBeUndefined();
    expect(dataRequestTokenKeyForId("unknown", env())).toBeUndefined();
  });

  it("lists exactly the variables that are missing or half configured", () => {
    expect(dataRequestTokenKeyringMissing(env())).toEqual([]);
    expect(dataRequestTokenKeyringMissing({} as NodeJS.ProcessEnv)).toEqual([
      "DATA_REQUEST_TOKEN_CURRENT_KEY_ID",
      "DATA_REQUEST_TOKEN_CURRENT_SECRET",
    ]);
    expect(
      dataRequestTokenKeyringMissing(env({ DATA_REQUEST_TOKEN_PREVIOUS_KEY_ID: "k0" })),
    ).toEqual(["DATA_REQUEST_TOKEN_PREVIOUS_SECRET"]);
    expect(
      dataRequestTokenKeyringMissing(env({ DATA_REQUEST_TOKEN_PREVIOUS_SECRET: SECRET_B })),
    ).toEqual(["DATA_REQUEST_TOKEN_PREVIOUS_KEY_ID"]);
  });
});

describe("data-request token derivation", () => {
  it("is deterministic, 64 hex chars, and differs per secret and per request", () => {
    const token = deriveDataRequestToken(REQUEST_ID, EMAIL, SECRET_A);
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(deriveDataRequestToken(REQUEST_ID, EMAIL, SECRET_A)).toBe(token);
    expect(deriveDataRequestToken(REQUEST_ID, EMAIL, SECRET_B)).not.toBe(token);
    expect(deriveDataRequestToken("11111111-2222-4333-8444-555555555556", EMAIL, SECRET_A)).not.toBe(token);
  });

  it("rejects a malformed id and a weak secret", () => {
    expect(() => deriveDataRequestToken("not-a-uuid", EMAIL, SECRET_A)).toThrow(TypeError);
    expect(() => deriveDataRequestToken(REQUEST_ID, EMAIL, "short")).toThrow(
      DataRequestTokenConfigurationError,
    );
  });

  it("matches a token only against the hash of that exact token", () => {
    const token = deriveDataRequestToken(REQUEST_ID, EMAIL, SECRET_A);
    const hash = hashDataRequestToken(token);
    expect(tokenHashMatches(token, hash)).toBe(true);
    expect(tokenHashMatches(deriveDataRequestToken(REQUEST_ID, EMAIL, SECRET_B), hash)).toBe(false);
    expect(tokenHashMatches("zz", hash)).toBe(false);
    expect(tokenHashMatches(token, "nothex")).toBe(false);
    expect(tokenHashMatches(token, 42)).toBe(false);
    expect(isDataRequestToken(token.toUpperCase())).toBe(false);
  });

  it("belongs to one address: another address, or none, has another token", () => {
    const token = deriveDataRequestToken(REQUEST_ID, EMAIL, SECRET_A);
    expect(deriveDataRequestToken(REQUEST_ID, "eve@example.test", SECRET_A)).not.toBe(token);
    expect(deriveFirstDataRequestToken(REQUEST_ID, SECRET_A)).not.toBe(token);
    expect(() => deriveDataRequestToken(REQUEST_ID, "", SECRET_A)).toThrow(TypeError);
    // Links that are already mailed: the first form is what it always was.
    expect(deriveFirstDataRequestToken(REQUEST_ID, SECRET_A)).toBe(
      createHmac("sha256", SECRET_A).update(`yulalab:data-request-verification:v1:${REQUEST_ID}`).digest("hex"));
  });

  it("gives a stored row its token only when the row holds the hash of it; the first form only under the previous key", () => {
    const ring = env({ DATA_REQUEST_TOKEN_PREVIOUS_KEY_ID: "k0", DATA_REQUEST_TOKEN_PREVIOUS_SECRET: SECRET_B });
    const forRow = (token: string, keyId: string, email = EMAIL) =>
      dataRequestTokenForRow({ id: REQUEST_ID, email, tokenHash: hashDataRequestToken(token) }, keyId, ring);
    for (const [keyId, secret, first] of [["k1", SECRET_A, false], ["k0", SECRET_B, true]] as const) {
      const token = deriveDataRequestToken(REQUEST_ID, EMAIL, secret);
      expect(forRow(token, keyId), keyId).toBe(token);
      expect(forRow(token, keyId, "eve@example.test"), keyId).toBeUndefined();
      const old = deriveFirstDataRequestToken(REQUEST_ID, secret);
      expect(forRow(old, keyId), keyId).toBe(first ? old : undefined);
    }
    expect(forRow(deriveDataRequestToken(REQUEST_ID, EMAIL, SECRET_A), "k0")).toBeUndefined();
    expect(forRow(deriveDataRequestToken(REQUEST_ID, EMAIL, SECRET_A), "k9")).toBeUndefined();
    expect(dataRequestTokenForRow({ id: REQUEST_ID, email: EMAIL, tokenHash: null }, "k0", ring)).toBeUndefined();
  });

  it("puts the token in the URL fragment, and names the language, Turkish too (YL-067 a)", () => {
    const token = sealDataRequestLink(deriveDataRequestToken(REQUEST_ID, EMAIL, SECRET_A), new Date(), SECRET_A);
    expect(dataRequestVerificationUrl(token, "tr")).toBe(
      `https://yulalab.com/tr/data-request/verify#token=${token}`,
    );
    expect(dataRequestVerificationUrl(token, "en")).toBe(
      `https://yulalab.com/en/data-request/verify#token=${token}`,
    );
    for (const other of ["short", token.slice(0, 64)]) expect(() => dataRequestVerificationUrl(other, "tr")).toThrow(TypeError);
  });

  describe("the link in the mail (YL-092)", () => {
    const token = deriveDataRequestToken(REQUEST_ID, EMAIL, SECRET_A);
    const queueEnd = new Date("2026-12-25T12:00:00.500Z");
    const link = sealDataRequestLink(token, queueEnd, SECRET_A);
    const early = new Date("2026-12-25T12:00:00Z");
    const later = (ms: number) => new Date(queueEnd.getTime() + ms);

    it("holds the token, its end and the seal, and is the same in every mail of one request", () => {
      expect(link).toMatch(/^[0-9a-f]{104}$/);
      expect(link.startsWith(token)).toBe(true);
      expect(sealDataRequestLink(token, queueEnd, SECRET_A)).toBe(link);
      expect(openDataRequestLink(link, early, env())).toBe(token);
    });

    it("is good for the whole day after the last moment a mail can leave, and ends an hour later", () => {
      expect(openDataRequestLink(link, later(24 * 3_600_000), env())).toBe(token);
      expect(openDataRequestLink(link, later(25 * 3_600_000 - 1), env())).toBe(token);
      expect(openDataRequestLink(link, later(25 * 3_600_000 + 1_000), env())).toBeNull();
    });

    it("no digit of it can be changed", () => {
      for (let i = 0; i < link.length; i += 1) {
        const other = link.slice(0, i) + (link[i] === "0" ? "1" : "0") + link.slice(i + 1);
        expect(openDataRequestLink(other, early, env()), String(i)).toBeNull();
      }
      for (const odd of ["", "x", token, link.toUpperCase(), `${link}0`, `${link}\n`, link.slice(1)]) expect(openDataRequestLink(odd, early, env())).toBeNull();
    });

    it("stays good while its key is the previous one, and not after that", () => {
      const changed = { DATA_REQUEST_TOKEN_CURRENT_KEY_ID: "k2", DATA_REQUEST_TOKEN_CURRENT_SECRET: SECRET_B };
      expect(openDataRequestLink(link, early, env({ ...changed, DATA_REQUEST_TOKEN_PREVIOUS_KEY_ID: "k1", DATA_REQUEST_TOKEN_PREVIOUS_SECRET: SECRET_A }))).toBe(token);
      expect(openDataRequestLink(link, early, env(changed))).toBeNull();
    });

    it("a previous key that is only half set stops no link of the current one, and calls no other link wrong", () => {
      const half = env({ DATA_REQUEST_TOKEN_PREVIOUS_KEY_ID: "k0" });
      expect(openDataRequestLink(link, early, half)).toBe(token);
      expect(() => openDataRequestLink(sealDataRequestLink(token, queueEnd, SECRET_B), early, half)).toThrow(DataRequestTokenConfigurationError);
    });

    it("without a safe key nobody is told that a link is wrong", () => {
      expect(() => openDataRequestLink(link, early, env({ DATA_REQUEST_TOKEN_CURRENT_SECRET: "short" }))).toThrow(DataRequestTokenConfigurationError);
      expect(() => sealDataRequestLink(token, queueEnd, "short")).toThrow(DataRequestTokenConfigurationError);
      expect(() => sealDataRequestLink("short", queueEnd, SECRET_A)).toThrow(TypeError);
      expect(() => sealDataRequestLink(token, new Date(Number.NaN), SECRET_A)).toThrow(TypeError);
    });
  });
});
