import { createHmac, timingSafeEqual } from "node:crypto";

export interface VerifyOptions {
  secret: string;
  rawBody: string;
  signatureHeader?: string;
  timestampHeader?: string;
  /** Maximum clock skew / replay age in seconds (default 300s). */
  maxSkewSeconds?: number;
  nowSeconds?: number;
}

export interface VerifyResult {
  ok: boolean;
  reason?: string;
}

export function normalizeSignatureHex(sig: string): string {
  const trimmed = sig.trim();
  if (trimmed.toLowerCase().startsWith("sha256=")) {
    return trimmed.slice(7).toLowerCase();
  }
  return trimmed.toLowerCase();
}

export function computeHmacSha256(secret: string, payload: string): string {
  return createHmac("sha256", secret).update(payload, "utf8").digest("hex");
}

/**
 * Constant-time HMAC-SHA256 webhook verification with optional timestamp replay protection.
 * If `timestampHeader` is present, validates timestamp freshness AND verifies HMAC strictly over
 * `${timestamp}.${rawBody}`; otherwise verifies over `rawBody`.
 */
export function verifyWebhookSignature(opts: VerifyOptions): VerifyResult {
  if (!opts.signatureHeader) {
    return { ok: false, reason: "missing signature header" };
  }
  const maxSkew = opts.maxSkewSeconds ?? 300;
  const nowSec = opts.nowSeconds ?? Math.floor(Date.now() / 1000);

  if (opts.timestampHeader !== undefined) {
    const parsed = Number(opts.timestampHeader.trim());
    if (!Number.isFinite(parsed) || parsed <= 0) {
      return { ok: false, reason: "invalid timestamp header" };
    }
    const tsSec = parsed > 1_000_000_000_000 ? Math.floor(parsed / 1000) : Math.floor(parsed);
    if (Math.abs(nowSec - tsSec) > maxSkew) {
      return { ok: false, reason: "timestamp outside replay window" };
    }
  }

  const provided = normalizeSignatureHex(opts.signatureHeader);
  if (!/^[0-9a-f]{64}$/.test(provided)) {
    return { ok: false, reason: "malformed signature digest" };
  }
  const providedBuf = Buffer.from(provided, "hex");

  // Bind HMAC strictly to `${timestamp}.${rawBody}` whenever a timestamp header is present
  // so a captured raw-body signature cannot be replayed with a forged fresh timestamp.
  const signedPayload =
    opts.timestampHeader !== undefined
      ? `${opts.timestampHeader.trim()}.${opts.rawBody}`
      : opts.rawBody;
  const expectedBuf = Buffer.from(computeHmacSha256(opts.secret, signedPayload), "hex");
  if (expectedBuf.length === providedBuf.length && timingSafeEqual(expectedBuf, providedBuf)) {
    return { ok: true };
  }
  return { ok: false, reason: "signature mismatch" };
}
