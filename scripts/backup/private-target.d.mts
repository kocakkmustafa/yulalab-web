export function sign(request: {
  method: string;
  url: URL;
  headers?: Record<string, string>;
  payloadHash: string;
  keyId: string;
  secret: string;
  region: string;
  now: Date;
}): Record<string, string>;
