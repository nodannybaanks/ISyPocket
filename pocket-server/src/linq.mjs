// Linq iMessage adapter: webhook verification + inbound parsing + outbound sender interface.
// Contract taken from docs.linqapp.com (Standard Webhooks, message.received). See INTEGRATIONS.md.
import { createHmac, timingSafeEqual } from "node:crypto";
import { parseMediaParts } from "./linq_media.mjs";

export const MAX_SKEW_SECONDS = 5 * 60;

export class WebhookError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** Header lookup that ignores case (Node lowercases, tests may not). */
function header(headers, name) {
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name);
  const value = key === undefined ? undefined : headers[key];
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Verify a Standard Webhooks signature.
 * signed content = `${webhook-id}.${webhook-timestamp}.${rawBody}`, HMAC-SHA256,
 * key = base64-decoded secret without the `whsec_` prefix; header holds `v1,<base64>` (space separated list).
 */
export function verifyWebhook({ headers, rawBody, secret, now = Date.now() }) {
  if (!secret) throw new WebhookError("no_secret", "Webhook secret not configured");
  const id = header(headers, "webhook-id");
  const timestamp = header(headers, "webhook-timestamp");
  const signature = header(headers, "webhook-signature");
  if (!id || !timestamp || !signature) throw new WebhookError("missing_headers", "Missing webhook headers");

  const ts = Number(timestamp);
  if (!Number.isInteger(ts)) throw new WebhookError("bad_timestamp", "Invalid timestamp");
  if (Math.abs(now / 1000 - ts) > MAX_SKEW_SECONDS) throw new WebhookError("stale", "Timestamp outside tolerance");

  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const body = Buffer.isBuffer(rawBody) ? rawBody.toString("utf8") : String(rawBody);
  const expected = createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest();

  const ok = signature.split(" ").some((part) => {
    const [version, value] = part.split(",", 2);
    if (version !== "v1" || !value) return false;
    const given = Buffer.from(value, "base64");
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
  if (!ok) throw new WebhookError("bad_signature", "Signature mismatch");
  return { webhookId: id, timestamp: ts };
}

/** Helper for tests and local simulation: sign like Linq would. */
export function signWebhook({ id, timestamp, rawBody, secret }) {
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const sig = createHmac("sha256", key).update(`${id}.${timestamp}.${rawBody}`).digest("base64");
  return { "webhook-id": id, "webhook-timestamp": String(timestamp), "webhook-signature": `v1,${sig}` };
}

/**
 * Normalise a `message.received` event (webhook_version 2026-02-03, with 2025-01-01 fallback).
 * Returns null for any other event type: those are acknowledged and ignored.
 */
export function parseInbound(event) {
  if (!event || (event.event_type ?? event.type) !== "message.received") return null;
  const data = event.data || {};
  const parts = data.parts || data.message?.parts || [];
  const text = parts.filter((p) => p && p.type === "text").map((p) => String(p.value ?? "")).join("\n").trim();
  const sender = data.sender_handle?.handle ?? data.sender_handle ?? data.from_handle?.handle ?? data.from_handle ?? data.from;
  return {
    eventId: String(event.event_id ?? ""),
    chatId: String(data.chat?.id ?? data.chat_id ?? ""),
    sender: typeof sender === "string" ? sender : "",
    text,
    // Attachments ({ id, url, mimeType, filename, sizeBytes }). The URL is presigned and short-lived; never log it.
    media: parseMediaParts(parts),
    createdAt: event.created_at ?? null,
  };
}

export const LINQ_API_BASE = "https://api.linqapp.com/api/partner";

/**
 * Real outbound sender: POST /v3/chats/{chatId}/messages with a text part.
 * The API key is read by the caller from the environment; it is never logged.
 * Failures are reported, not thrown, so a webhook is never retried because a reply failed.
 */
export class LinqSender {
  constructor({ apiKey, baseUrl = LINQ_API_BASE, fetchImpl = fetch, timeoutMs = 8000, log = () => {} }) {
    if (!apiKey) throw new Error("LinqSender needs an API key");
    Object.assign(this, { apiKey, baseUrl, fetchImpl, timeoutMs, log });
  }

  async send(chatId, text) {
    if (!/^[0-9a-fA-F-]{8,64}$/.test(chatId ?? "")) return { ok: false, error: "bad_chat_id" };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await this.fetchImpl(`${this.baseUrl}/v3/chats/${encodeURIComponent(chatId)}/messages`, {
        method: "POST",
        signal: controller.signal,
        headers: { "content-type": "application/json", authorization: `Bearer ${this.apiKey}` },
        body: JSON.stringify({ message: { parts: [{ type: "text", value: String(text).slice(0, 2000) }] } }),
      });
      if (!res.ok) { this.log(`linq send failed: HTTP ${res.status}`); return { ok: false, error: `http_${res.status}` }; }
      const body = await res.json().catch(() => ({}));
      return { ok: true, id: body?.message?.id ?? null, status: body?.message?.delivery_status ?? null };
    } catch (err) {
      this.log(`linq send failed: ${err.name === "AbortError" ? "timeout" : "network"}`);
      return { ok: false, error: err.name === "AbortError" ? "timeout" : "network" };
    } finally {
      clearTimeout(timer);
    }
  }
}

/** Outbound messages go through an injected sender. The default only records them. */
export class RecordingSender {
  constructor() { this.sent = []; }
  async send(chatId, text) {
    this.sent.push({ chatId, text });
    return { ok: true, mock: true };
  }
}
