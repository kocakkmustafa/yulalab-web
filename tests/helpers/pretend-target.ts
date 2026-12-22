import { createHash, createHmac } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";

/**
 * YL-055: a pretended private storage on 127.0.0.1 that speaks the few S3 requests scripts/backup/private-target.mjs uses.
 * It rebuilds the signature from what arrives and refuses a wrong one, like a real target. `fault` makes it misbehave.
 * Plain JavaScript types only: scripts/backup/proof.mjs loads this file with Node's own type stripping.
 */
export const ACCESS = { keyId: "pretend-key-id", secret: "pretend-secret", region: "pretend-1", bucket: "copies" };

export type Fault = "" | "full" | "full-hangs-up" | "away" | "away-once" | "cut" | "changed" | "public-list" | "public-copies" | "moved" | "no-note" | "locked-answer-lost" | "locked-note-lost";

const sha = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");
const mac = (key: Buffer | string, text: string) => createHmac("sha256", key).update(text).digest();

function signedRight(req: http.IncomingMessage, body: Buffer): boolean {
  const auth = /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([^/]+)\/s3\/aws4_request, ?SignedHeaders=([^,]+), ?Signature=([0-9a-f]{64})$/.exec(req.headers.authorization ?? "");
  if (!auth) return false;
  const [, keyId, day, region, signedNames, signature] = auth;
  const stamp = String(req.headers["x-amz-date"]);
  const [pathname, query = ""] = (req.url ?? "").split("?");
  const wanted = String(req.headers["x-amz-content-sha256"] ?? sha(body));
  const names = signedNames.split(";");
  if (keyId !== ACCESS.keyId || region !== ACCESS.region || !names.includes("host") || wanted !== sha(body) || !stamp.startsWith(day)) return false;
  const canonical = [req.method, pathname, query.split("&").sort().join("&"), ...names.map((n) => `${n}:${req.headers[n]}`), "", signedNames, wanted].join("\n");
  const text = ["AWS4-HMAC-SHA256", stamp, `${day}/${region}/s3/aws4_request`, sha(canonical)].join("\n");
  const key = mac(mac(mac(mac(`AWS4${ACCESS.secret}`, day), region), "s3"), "aws4_request");
  return createHmac("sha256", key).update(text).digest("hex") === signature;
}

export async function startPretendTarget() {
  const copies = new Map<string, { body: Buffer; note?: string }>();
  const state = { fault: "" as Fault, pageSize: 1000, requests: [] as string[], refusedOnce: false };

  const server = http.createServer((req, res) => {
    const [pathname, query = ""] = (req.url ?? "").split("?");
    const key = decodeURIComponent(pathname).slice(`/${ACCESS.bucket}/`.length);
    const params = new URLSearchParams(query);
    state.requests.push(`${req.method} ${key || "(list)"}${req.headers.authorization ? "" : " without access"}`);
    const say = (status: number, code: string) => void res.writeHead(status, { "content-type": "application/xml" }).end(`<Error><Code>${code}</Code></Error>`);
    if (state.fault === "away" || (state.fault === "away-once" && req.method === "PUT" && !state.refusedOnce)) {
      state.refusedOnce = true;
      return void req.socket.destroy();
    }
    if (state.fault === "full-hangs-up" && req.method === "PUT") {
      say(507, "InsufficientStorage");
      return void res.on("finish", () => req.socket.destroySoon());
    }
    const parts: Buffer[] = [];
    req.on("data", (part: Buffer) => parts.push(part));
    req.on("end", () => {
      const body = Buffer.concat(parts);
      const open = (state.fault === "public-list" && !key) || (state.fault === "public-copies" && key !== "");
      if (state.fault === "moved") return void res.writeHead(307, { location: "https://elsewhere.example/" }).end();
      if (!open && !signedRight(req, body)) return say(403, "AccessDenied");
      if (!key) {
        const all = [...copies.keys()].filter((k) => k.startsWith(params.get("prefix") ?? "")).sort();
        const from = Number(params.get("continuation-token")?.slice("a+b/=".length) ?? 0);
        const page = all.slice(from, from + state.pageSize);
        const more = from + page.length < all.length;
        const items = page.map((k) => `<Contents><Key>${k}</Key><Size>${copies.get(k)!.body.length}</Size></Contents>`).join("");
        const token = more ? `<NextContinuationToken>a+b/=${from + page.length}</NextContinuationToken>` : "";
        return void res.end(`<?xml version="1.0"?><ListBucketResult><IsTruncated>${more}</IsTruncated>${items}${token}</ListBucketResult>`);
      }
      if (req.method === "PUT") {
        // Like a bucket with a lock: no upload without its md5, no second one under the same name.
        if (req.headers["content-md5"] !== createHash("md5").update(body).digest("base64")) return say(400, "InvalidRequest");
        if (copies.has(key)) return say(409, "ObjectLockedByBucketPolicy");
        if (state.fault === "full") return say(403, "QuotaExceeded");
        copies.set(key, { body, note: req.headers["x-amz-meta-sha256"] as string | undefined });
        if (state.fault === "locked-answer-lost" || (state.fault === "locked-note-lost" && key.endsWith(".ok"))) return void req.socket.destroy();
        return void res.writeHead(200).end();
      }
      const copy = copies.get(key);
      if (!copy) return say(404, "NoSuchKey");
      let out = copy.body;
      if (state.fault === "cut") out = out.subarray(0, Math.floor(out.length * 0.7));
      if (state.fault === "changed") {
        out = Buffer.from(out);
        out[out.length - 40] ^= 1;
      }
      res.writeHead(200, { "content-length": out.length, ...(copy.note && state.fault !== "no-note" ? { "x-amz-meta-sha256": copy.note } : {}) });
      res.end(req.method === "HEAD" ? undefined : out);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    copies,
    state,
    origin,
    env: {
      YULA_BACKUP_TARGET_URL: `${origin}/${ACCESS.bucket}/site`,
      YULA_BACKUP_TARGET_REGION: ACCESS.region,
      YULA_BACKUP_TARGET_KEY_ID: ACCESS.keyId,
      YULA_BACKUP_TARGET_SECRET: ACCESS.secret,
    },
    setFault(fault: Fault) {
      state.fault = fault;
      state.refusedOnce = false;
      state.requests.length = 0;
    },
    close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}
