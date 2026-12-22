import { describe, expect, it } from "vitest";
import {
  DataRequestTokenConfigurationError,
  dataRequestTokenKeyForId,
  dataRequestTokenKeyring,
  dataRequestTokenKeyringMissing,
  dataRequestVerificationUrl,
  deriveDataRequestToken,
  hashDataRequestToken,
  isDataRequestToken,
  tokenHashMatches,
} from "@/server/data-request-token";

const SECRET_A = "a".repeat(32);
const SECRET_B = "b".repeat(40);
const REQUEST_ID = "11111111-2222-4333-8444-555555555555";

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
    const token = deriveDataRequestToken(REQUEST_ID, SECRET_A);
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(deriveDataRequestToken(REQUEST_ID, SECRET_A)).toBe(token);
    expect(deriveDataRequestToken(REQUEST_ID, SECRET_B)).not.toBe(token);
    expect(deriveDataRequestToken("11111111-2222-4333-8444-555555555556", SECRET_A)).not.toBe(token);
  });

  it("rejects a malformed id and a weak secret", () => {
    expect(() => deriveDataRequestToken("not-a-uuid", SECRET_A)).toThrow(TypeError);
    expect(() => deriveDataRequestToken(REQUEST_ID, "short")).toThrow(
      DataRequestTokenConfigurationError,
    );
  });

  it("matches a token only against the hash of that exact token", () => {
    const token = deriveDataRequestToken(REQUEST_ID, SECRET_A);
    const hash = hashDataRequestToken(token);
    expect(tokenHashMatches(token, hash)).toBe(true);
    expect(tokenHashMatches(deriveDataRequestToken(REQUEST_ID, SECRET_B), hash)).toBe(false);
    expect(tokenHashMatches("zz", hash)).toBe(false);
    expect(tokenHashMatches(token, "nothex")).toBe(false);
    expect(tokenHashMatches(token, 42)).toBe(false);
    expect(isDataRequestToken(token.toUpperCase())).toBe(false);
  });

  it("puts the token in the URL fragment, and names the language, Turkish too (YL-067 a)", () => {
    const token = deriveDataRequestToken(REQUEST_ID, SECRET_A);
    expect(dataRequestVerificationUrl(token, "tr")).toBe(
      `https://yulalab.com/tr/data-request/verify#token=${token}`,
    );
    expect(dataRequestVerificationUrl(token, "en")).toBe(
      `https://yulalab.com/en/data-request/verify#token=${token}`,
    );
    expect(() => dataRequestVerificationUrl("short", "tr")).toThrow(TypeError);
  });
});
