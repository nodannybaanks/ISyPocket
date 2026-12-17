// Inbound Linq media: keep the attachment URL from the webhook, then download it safely.
// Rules:
//  - images only (PNG, JPEG, WebP, GIF), checked twice: declared mime_type and the file's own bytes
//  - only from Linq's hosts (https, port 443, no credentials in the URL, no IP literals)
//  - size limit, checked against size_bytes, Content-Length and the bytes actually read
//  - no API key is sent: Linq gives a presigned URL (valid about one hour)
//  - the URL is never logged or stored in the audit log
import { createHash } from "node:crypto";
import { isIP } from "node:net";

export const IMAGE_TYPES = Object.freeze({ "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" });
// An entry that starts with "." matches that domain and its subdomains.
export const DEFAULT_MEDIA_HOSTS = Object.freeze(["cdn.linqapp.com", ".linqapp.com"]);
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_REDIRECTS = 2;

export class MediaError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** Media parts of a Linq message (`{type:"media", url, mime_type, filename, size_bytes, id}`). */
export function parseMediaParts(parts) {
  if (!Array.isArray(parts)) return [];
  return parts
    .filter((p) => p && p.type === "media" && typeof p.url === "string" && p.url)
    .map((p) => ({
      id: typeof p.id === "string" ? p.id : null,
      url: p.url,
      mimeType: typeof p.mime_type === "string" ? p.mime_type.toLowerCase() : "",
      filename: typeof p.filename === "string" ? p.filename.slice(0, 120) : "",
      sizeBytes: Number.isFinite(Number(p.size_bytes)) ? Number(p.size_bytes) : null,
    }));
}

export function parseHostList(value) {
  const list = String(value ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  return list.length ? list : [...DEFAULT_MEDIA_HOSTS];
}

export function isAllowedMediaUrl(raw, allowedHosts = DEFAULT_MEDIA_HOSTS) {
  let url;
  try { url = new URL(raw); } catch { return false; }
  if (url.protocol !== "https:") return false;
  if (url.username || url.password) return false;
  if (url.port && url.port !== "443") return false;
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (!host || isIP(host) || host.startsWith("[")) return false;
  return allowedHosts.some((entry) => (entry.startsWith(".") ? host.endsWith(entry) && host.length > entry.length : host === entry));
}

/** What the file says it is, from its first bytes. */
export function sniffImage(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  const head = buf.subarray(0, 12).toString("latin1");
  if (head.startsWith("GIF87a") || head.startsWith("GIF89a")) return "image/gif";
  if (head.startsWith("RIFF") && head.slice(8, 12) === "WEBP") return "image/webp";
  if (head.slice(4, 8) === "ftyp" && /^(heic|heix|hevc|mif1|msf1)$/.test(head.slice(8, 12))) return "image/heic";
  return null;
}

/**
 * Download one Linq image into memory. Throws MediaError with a stable code:
 * not_image, unsupported_format, host_not_allowed, too_large, http_<n>, too_many_redirects, timeout, network, empty.
 */
export async function fetchLinqImage(media, { fetchImpl = fetch, allowedHosts = DEFAULT_MEDIA_HOSTS, maxBytes = MAX_IMAGE_BYTES, timeoutMs = 15_000 } = {}) {
  const declared = media?.mimeType ?? "";
  if (!declared.startsWith("image/")) throw new MediaError("not_image", "Attachment is not an image");
  if (declared === "image/heic" || declared === "image/heif") throw new MediaError("unsupported_format", "HEIC images are not supported yet");
  if (!IMAGE_TYPES[declared]) throw new MediaError("unsupported_format", "Image type not supported");
  if (media.sizeBytes !== null && media.sizeBytes > maxBytes) throw new MediaError("too_large", "Image over the size limit");

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let url = media.url;
    let res;
    for (let hop = 0; ; hop += 1) {
      if (!isAllowedMediaUrl(url, allowedHosts)) throw new MediaError("host_not_allowed", "Media host is not allowed");
      res = await fetchImpl(url, { method: "GET", redirect: "manual", signal: controller.signal, headers: { accept: Object.keys(IMAGE_TYPES).join(", ") } });
      if (res.status >= 300 && res.status < 400) {
        if (hop >= MAX_REDIRECTS) throw new MediaError("too_many_redirects", "Too many redirects");
        const next = res.headers?.get?.("location");
        if (!next) throw new MediaError(`http_${res.status}`, "Redirect without location");
        url = new URL(next, url).toString();
        continue;
      }
      break;
    }
    if (!res.ok) throw new MediaError(`http_${res.status}`, "Download failed");
    const length = Number(res.headers?.get?.("content-length"));
    if (Number.isFinite(length) && length > maxBytes) throw new MediaError("too_large", "Image over the size limit");

    const chunks = [];
    let total = 0;
    if (res.body && typeof res.body.getReader === "function") {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) { await reader.cancel().catch(() => {}); throw new MediaError("too_large", "Image over the size limit"); }
        chunks.push(Buffer.from(value));
      }
    } else {
      const buf = Buffer.from(await res.arrayBuffer());
      total = buf.length;
      if (total > maxBytes) throw new MediaError("too_large", "Image over the size limit");
      chunks.push(buf);
    }
    const bytes = Buffer.concat(chunks);
    if (!bytes.length) throw new MediaError("empty", "Empty download");
    const type = sniffImage(bytes);
    if (type === "image/heic") throw new MediaError("unsupported_format", "HEIC images are not supported yet");
    if (!type || !IMAGE_TYPES[type]) throw new MediaError("not_image", "Downloaded file is not a supported image");
    return { bytes, type, ext: IMAGE_TYPES[type], sizeBytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
  } catch (err) {
    if (err instanceof MediaError) throw err;
    if (err?.name === "AbortError") throw new MediaError("timeout", "Download timed out");
    throw new MediaError("network", "Download failed");
  } finally {
    clearTimeout(timer);
  }
}
