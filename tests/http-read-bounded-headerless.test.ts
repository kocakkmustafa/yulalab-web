import { describe, expect, it } from "vitest";
import { readBounded } from "@/server/http";

// WEB-075 slice 5: the branch of readBounded that runs when a request carries no body stream.
describe("readBounded without a body stream", () => {
  it("returns the empty text for a body-less request", async () => {
    const result = await readBounded(new Request("https://yulalab.com/api/x", { method: "GET" }), 16);
    expect(result).toEqual({ ok: true, text: "" });
  });

  it("applies the byte cap to the text it reads", async () => {
    const request = { body: null, text: async () => "ü".repeat(5) } as unknown as Request;
    // 5 two-byte characters are 10 bytes: over a 9-byte cap, inside a 10-byte cap.
    expect(await readBounded(request, 9)).toEqual({ ok: false, reason: "too_large" });
    expect(await readBounded(request, 10)).toEqual({ ok: true, text: "ü".repeat(5) });
  });

  it("reports stream_error when the text cannot be read", async () => {
    const request = { body: null, text: async () => { throw new Error("aborted"); } } as unknown as Request;
    expect(await readBounded(request, 16)).toEqual({ ok: false, reason: "stream_error" });
  });
});
