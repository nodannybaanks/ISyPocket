// Linq image -> FlowSight -> reply in the same chat. Everything is mocked: no network, no real Linq messages.
// A real FlowSight run is tested only when POCKET_FLOWSIGHT_DIR points to a FlowSight checkout.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseInbound, signWebhook, RecordingSender } from "../src/linq.mjs";
import { parseMediaParts, isAllowedMediaUrl, fetchLinqImage, sniffImage, MediaError, parseHostList } from "../src/linq_media.mjs";
import { FlowSightRunner, LinqImageAnalyzer, summarizeFlowSight, FlowSightError } from "../src/flowsight.mjs";
import { MockPlanner } from "../src/planner.mjs";
import { SimulatedDevice } from "../src/device.mjs";
import { TaskService, STATUS } from "../src/tasks.mjs";
import { createPocketServer } from "../src/server.mjs";

const OWNER = "+15550000001"; // fictional test handle
const STRANGER = "+15550000009";
const T0 = 1_800_000_000_000;
const MEDIA_URL = "https://cdn.linqapp.com/attachments/a1b2c3d4/photo.png?signature=test";
const REPORT = JSON.parse(readFileSync(new URL("./fixtures/flowsight_one_shot.json", import.meta.url), "utf8"));
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), randomBytes(64)]);

function mediaPart(over = {}) {
  return { type: "media", id: "f13dda7d-ecac-49eb-b3fe-16fe286abf19", url: MEDIA_URL, mime_type: "image/png", filename: "photo.png", size_bytes: PNG.length, ...over };
}

function inbound(parts, { eventId = "evt-img-1", sender = OWNER } = {}) {
  return {
    api_version: "v3",
    event_id: eventId,
    event_type: "message.received",
    created_at: new Date(T0).toISOString(),
    data: { chat: { id: "chat-1" }, sender_handle: { handle: sender }, parts },
  };
}

/** fetch double: a map of url -> response spec; records every call. */
function fakeFetch(routes) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, init });
    const r = routes[url];
    if (!r) throw new TypeError("unexpected url");
    const headers = new Headers(r.headers ?? {});
    const body = r.body ?? Buffer.alloc(0);
    return {
      status: r.status ?? 200,
      ok: (r.status ?? 200) >= 200 && (r.status ?? 200) < 300,
      headers,
      body: new ReadableStream({ start(c) { if (body.length) c.enqueue(new Uint8Array(body)); c.close(); } }),
    };
  };
  return { impl, calls };
}

function fakeRunner(report = REPORT) {
  const runs = [];
  return { runs, analyze: async (image) => { runs.push(image); return report; } };
}

function setup({ imageAnalyzer } = {}) {
  const sender = new RecordingSender();
  const service = new TaskService({
    identities: new Map([[OWNER, { userId: "user-1", deviceId: "dev-1" }]]),
    devices: new Map([["dev-1", new SimulatedDevice({ id: "dev-1", owner: "user-1" })]]),
    planner: new MockPlanner(),
    sender,
    imageAnalyzer,
    now: () => T0,
  });
  return { service, sender };
}

// --- Step 1: keep the image's URL from the Linq payload ------------------------

test("parseInbound keeps media parts next to the text", () => {
  const msg = parseInbound(inbound([{ type: "text", value: "¿qué dice?" }, mediaPart()]));
  assert.equal(msg.text, "¿qué dice?");
  assert.equal(msg.media.length, 1);
  assert.deepEqual(msg.media[0], { id: "f13dda7d-ecac-49eb-b3fe-16fe286abf19", url: MEDIA_URL, mimeType: "image/png", filename: "photo.png", sizeBytes: PNG.length });
  assert.deepEqual(parseInbound(inbound([{ type: "text", value: "hola" }])).media, []);
  // 2025-01-01 shape keeps parts under data.message
  const old = parseInbound({ type: "message.received", event_id: "e", data: { chat_id: "c", from: OWNER, message: { parts: [mediaPart()] } } });
  assert.equal(old.media[0].url, MEDIA_URL);
  assert.deepEqual(parseMediaParts([{ type: "media" }, null, { type: "media", url: "" }]), []);
});

// --- Step 2: download only images, only from Linq, with a size limit ----------

test("only https Linq hosts are allowed", () => {
  for (const ok of [MEDIA_URL, "https://media.linqapp.com/x.png", "https://cdn.linqapp.com:443/x"]) assert.equal(isAllowedMediaUrl(ok), true, ok);
  for (const bad of [
    "http://cdn.linqapp.com/x.png",
    "https://evil.example/x.png",
    "https://cdn.linqapp.com.evil.example/x.png",
    "https://notlinqapp.com/x.png",
    "https://linqapp.com/x.png", // the bare apex is not in the default list
    "https://user:pw@cdn.linqapp.com/x.png",
    "https://cdn.linqapp.com:8443/x.png",
    "https://127.0.0.1/x.png",
    "https://[::1]/x.png",
    "file:///etc/passwd",
    "not a url",
  ]) assert.equal(isAllowedMediaUrl(bad), false, bad);
  assert.deepEqual(parseHostList(""), ["cdn.linqapp.com", ".linqapp.com"]);
  assert.deepEqual(parseHostList(" A.example.com , .b.example "), ["a.example.com", ".b.example"]);
  assert.equal(isAllowedMediaUrl("https://x.b.example/i.png", parseHostList(".b.example")), true);
});

test("sniffImage reads the file's own bytes", () => {
  assert.equal(sniffImage(PNG), "image/png");
  assert.equal(sniffImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0])), "image/jpeg");
  assert.equal(sniffImage(Buffer.from("GIF89a000000")), "image/gif");
  assert.equal(sniffImage(Buffer.from("RIFF0000WEBPVP8 ")), "image/webp");
  assert.equal(sniffImage(Buffer.from("\0\0\0\x18ftypheic0000", "latin1")), "image/heic");
  assert.equal(sniffImage(Buffer.from("<html><body>hi</body></html>")), null);
});

test("fetchLinqImage downloads a PNG without sending any credentials", async () => {
  const f = fakeFetch({ [MEDIA_URL]: { body: PNG, headers: { "content-type": "image/png", "content-length": String(PNG.length) } } });
  const img = await fetchLinqImage(parseMediaParts([mediaPart()])[0], { fetchImpl: f.impl });
  assert.equal(img.type, "image/png");
  assert.equal(img.ext, "png");
  assert.equal(img.sizeBytes, PNG.length);
  assert.match(img.sha256, /^[0-9a-f]{64}$/);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].init.redirect, "manual");
  assert.equal(Object.keys(f.calls[0].init.headers).some((k) => k.toLowerCase() === "authorization"), false);
});

test("fetchLinqImage refuses non-images, HEIC, other hosts and big files", async () => {
  const media = (over) => parseMediaParts([mediaPart(over)])[0];
  const expectCode = async (promise, code) => {
    await assert.rejects(promise, (err) => err instanceof MediaError && err.code === code);
  };
  const never = fakeFetch({});
  await expectCode(fetchLinqImage(media({ mime_type: "video/mp4" }), { fetchImpl: never.impl }), "not_image");
  await expectCode(fetchLinqImage(media({ mime_type: "image/heic" }), { fetchImpl: never.impl }), "unsupported_format");
  await expectCode(fetchLinqImage(media({ mime_type: "image/svg+xml" }), { fetchImpl: never.impl }), "unsupported_format");
  await expectCode(fetchLinqImage(media({ url: "https://evil.example/a.png" }), { fetchImpl: never.impl }), "host_not_allowed");
  await expectCode(fetchLinqImage(media({ size_bytes: 9 * 1024 * 1024 }), { fetchImpl: never.impl }), "too_large");
  assert.equal(never.calls.length, 0, "nothing is downloaded when the payload already rules it out");

  const big = fakeFetch({ [MEDIA_URL]: { body: PNG, headers: { "content-length": String(50_000_000) } } });
  await expectCode(fetchLinqImage(media({ size_bytes: null }), { fetchImpl: big.impl }), "too_large");
  const streamed = fakeFetch({ [MEDIA_URL]: { body: Buffer.concat([PNG, randomBytes(2048)]) } });
  await expectCode(fetchLinqImage(media({ size_bytes: null }), { fetchImpl: streamed.impl, maxBytes: 1024 }), "too_large");

  const html = fakeFetch({ [MEDIA_URL]: { body: Buffer.from("<html>login</html> padding padding") } });
  await expectCode(fetchLinqImage(media(), { fetchImpl: html.impl }), "not_image");
  const heicBytes = fakeFetch({ [MEDIA_URL]: { body: Buffer.from("\0\0\0\x18ftypheic00000000", "latin1") } });
  await expectCode(fetchLinqImage(media(), { fetchImpl: heicBytes.impl }), "unsupported_format");
  const denied = fakeFetch({ [MEDIA_URL]: { status: 403 } });
  await expectCode(fetchLinqImage(media(), { fetchImpl: denied.impl }), "http_403");
  await expectCode(fetchLinqImage(media(), { fetchImpl: async () => { throw new TypeError("offline"); } }), "network");
});

test("redirects are followed only to allowed hosts", async () => {
  const media = parseMediaParts([mediaPart()])[0];
  const away = fakeFetch({ [MEDIA_URL]: { status: 302, headers: { location: "https://evil.example/steal.png" } } });
  await assert.rejects(fetchLinqImage(media, { fetchImpl: away.impl }), (e) => e.code === "host_not_allowed");
  assert.equal(away.calls.length, 1);
  const hop = "https://media.linqapp.com/final.png";
  const ok = fakeFetch({ [MEDIA_URL]: { status: 302, headers: { location: hop } }, [hop]: { body: PNG } });
  assert.equal((await fetchLinqImage(media, { fetchImpl: ok.impl })).type, "image/png");
  const loop = fakeFetch({ [MEDIA_URL]: { status: 302, headers: { location: MEDIA_URL } } });
  await assert.rejects(fetchLinqImage(media, { fetchImpl: loop.impl }), (e) => e.code === "too_many_redirects");
});

// --- Step 3: run the image through FlowSight -----------------------------------

test("FlowSightRunner runs the one-shot preset with VLM off and deletes the temp image", async () => {
  const calls = [];
  const execFileImpl = (cmd, args, opts, cb) => {
    calls.push({ cmd, args, opts, existed: existsSync(args[2]), bytes: readFileSync(args[2]) });
    cb(null, JSON.stringify(REPORT), "");
  };
  const runner = new FlowSightRunner({ dir: "/opt/FlowSight", execFileImpl, env: { PATH: "/usr/bin", HOME: "/home/x", HTTPS_PROXY: "http://proxy", LINQ_API_KEY: "secret", FLOWSIGHT_VLM_ENABLED: "1" } });
  const report = await runner.analyze({ bytes: PNG, ext: "png" });
  assert.equal(report.schema, "flowsight-screen-v1");
  const [call] = calls;
  assert.equal(call.cmd, "python3");
  assert.deepEqual(call.args.slice(0, 2), ["/opt/FlowSight/flowsight_screen.py", "-i"]);
  assert.deepEqual(call.args.slice(3), ["--one-shot", "--canonical", "--json"]);
  assert.match(call.args[2], /isypocket-flowsight-[^/]+\/image\.png$/);
  assert.equal(call.existed, true);
  assert.deepEqual(call.bytes, PNG);
  assert.equal(call.opts.cwd, "/opt/FlowSight");
  assert.equal(call.opts.env.FLOWSIGHT_VLM_ENABLED, "0");
  assert.equal(call.opts.env.HTTPS_PROXY, undefined);
  assert.equal(call.opts.env.LINQ_API_KEY, undefined);
  assert.equal(existsSync(call.args[2]), false, "temp image is deleted");

  const bad = new FlowSightRunner({ dir: "/opt/FlowSight", execFileImpl: (c, a, o, cb) => cb(null, "not json", "") });
  await assert.rejects(bad.analyze({ bytes: PNG, ext: "png" }), (e) => e instanceof FlowSightError && e.code === "bad_output");
  const slow = new FlowSightRunner({ dir: "/opt/FlowSight", execFileImpl: (c, a, o, cb) => cb(Object.assign(new Error("t"), { killed: true }), "", "") });
  await assert.rejects(slow.analyze({ bytes: PNG, ext: "png" }), (e) => e.code === "timeout");
  await assert.rejects(slow.analyze({ bytes: PNG, ext: "../x" }), (e) => e.code === "bad_ext");
  assert.equal(readdirSync(tmpdir()).filter((n) => n.startsWith("isypocket-flowsight-")).length, 0, "no temp folders left behind");
});

// --- Step 4: reply with a short description and a receipt -----------------------

test("summary keeps what FlowSight measured apart from what it infers", () => {
  const { text, receiptCode, facts } = summarizeFlowSight(REPORT, { image: { ext: "png", sizeBytes: 12_000, sha256: "ab".repeat(32) } });
  assert.match(text, /^FlowSight · imagen 800×450 PNG, 12 KB/);
  const [measured, inferred] = text.split("Inferido:");
  assert.match(measured, /Medido:/);
  assert.match(measured, /Fondo oscuro \(96% de la imagen\)/);
  assert.match(measured, /"Order #4821 confirmed"/);
  assert.match(measured, /"Total: 349\.00 MXN"/);
  assert.match(inferred, /"Track package" parece botón o campo/);
  assert.equal(receiptCode, `FS-${REPORT.content_sha256.slice(0, 8)}`);
  assert.match(text, new RegExp(`Recibo ${receiptCode} · imagen abababab$`));
  assert.ok(text.length <= 1500);
  assert.equal(facts.deterministic, true);

  const blank = summarizeFlowSight({ schema: "flowsight-screen-v1", full_size: [10, 10], artifacts: { ocr: { items: [] }, controls: { controls: [], total_detected: 0 } }, vision_complement: [{ reason: "graphic_region" }] });
  assert.match(blank.text, /No leí texto claro\. Eso no prueba que no haya texto\./);
  assert.match(blank.text, /1 zona gráfica sin texto legible/);
  assert.match(blank.text, /Parece una foto o un dibujo/);
  assert.equal(blank.receiptCode, "FS-sinhuella");
});

test("analyzer turns download and FlowSight failures into plain replies", async () => {
  const media = parseMediaParts([mediaPart()])[0];
  const okFetch = fakeFetch({ [MEDIA_URL]: { body: PNG } });
  const ok = await new LinqImageAnalyzer({ runner: fakeRunner(), fetchImpl: okFetch.impl }).analyze(media);
  assert.equal(ok.ok, true);
  assert.match(ok.text, /Recibo FS-/);
  const heic = await new LinqImageAnalyzer({ runner: fakeRunner(), fetchImpl: okFetch.impl }).analyze({ ...media, mimeType: "image/heic" });
  assert.deepEqual([heic.ok, heic.code], [false, "unsupported_format"]);
  assert.match(heic.text, /HEIC/);
  const broken = { analyze: async () => { throw new FlowSightError("failed", "x"); } };
  const fsFail = await new LinqImageAnalyzer({ runner: broken, fetchImpl: okFetch.impl }).analyze(media);
  assert.deepEqual([fsFail.ok, fsFail.stage], [false, "flowsight"]);
});

test("a linked sender's image is read and answered once in the same chat", async () => {
  const f = fakeFetch({ [MEDIA_URL]: { body: PNG } });
  const runner = fakeRunner();
  const { service, sender } = setup({ imageAnalyzer: new LinqImageAnalyzer({ runner, fetchImpl: f.impl }) });
  const msg = parseInbound(inbound([{ type: "text", value: "crea una nota" }, mediaPart()]));
  const res = await service.handleInbound(msg);
  assert.equal(res.outcome, "image_analyzed");
  assert.equal(sender.sent.length, 1);
  assert.equal(sender.sent[0].chatId, "chat-1");
  assert.match(sender.sent[0].text, /Medido:[\s\S]*Inferido:[\s\S]*Recibo FS-/);
  const task = service.tasks.get(res.taskId);
  assert.equal(task.status, STATUS.completed);
  assert.equal(task.action.kind, "image_analysis");
  assert.equal(task.approval, null);
  assert.equal(task.evidence.receiptCode, res.receiptCode);
  assert.equal(service.tasks.size, 1, "the caption is not planned as a second task");
  // Duplicate webhook delivery is handled once.
  assert.equal((await service.handleInbound(msg)).duplicate, true);
  assert.equal(f.calls.length, 1);
  assert.equal(sender.sent.length, 1);
  // Neither the audit log nor the app view carries the URL or the text read from the image.
  const dump = JSON.stringify([service.log, service.snapshot("user-1")]);
  assert.equal(dump.includes("cdn.linqapp.com"), false);
  assert.equal(dump.includes("Order #4821"), false);
});

test("strangers, other files and a disabled analyzer never trigger a download", async () => {
  const f = fakeFetch({ [MEDIA_URL]: { body: PNG } });
  const runner = fakeRunner();
  const on = setup({ imageAnalyzer: new LinqImageAnalyzer({ runner, fetchImpl: f.impl }) });
  assert.equal((await on.service.handleInbound(parseInbound(inbound([mediaPart()], { sender: STRANGER })))).outcome, "unlinked");
  assert.equal(on.sender.sent.length, 0);
  const pdf = await on.service.handleInbound(parseInbound(inbound([mediaPart({ mime_type: "application/pdf" })], { eventId: "pdf" })));
  assert.equal(pdf.outcome, "media_ignored");
  assert.match(on.sender.sent.at(-1).text, /solo leo imágenes/);
  assert.equal(f.calls.length, 0);

  const off = setup();
  const res = await off.service.handleInbound(parseInbound(inbound([mediaPart()])));
  assert.equal(res.outcome, "media_ignored");
  assert.match(off.sender.sent[0].text, /lectura de imágenes está apagada/);
  // With a caption and the analyzer off, the text keeps working as before.
  const caption = await off.service.handleInbound(parseInbound(inbound([{ type: "text", value: 'crea una nota "Demo"' }, mediaPart()], { eventId: "cap" })));
  assert.equal(caption.outcome, "awaiting_approval");
});

test("only the first image of a message is read, and failures are answered plainly", async () => {
  const f = fakeFetch({ [MEDIA_URL]: { body: PNG } });
  const runner = fakeRunner();
  const { service, sender } = setup({ imageAnalyzer: new LinqImageAnalyzer({ runner, fetchImpl: f.impl }) });
  const two = await service.handleInbound(parseInbound(inbound([mediaPart(), mediaPart({ id: "second" })])));
  assert.equal(two.outcome, "image_analyzed");
  assert.equal(runner.runs.length, 1);
  assert.match(sender.sent.at(-1).text, /Leí la primera de 2 imágenes/);

  const fail = await service.handleInbound(parseInbound(inbound([mediaPart({ url: "https://evil.example/x.png" })], { eventId: "evil" })));
  assert.equal(fail.outcome, "image_failed");
  assert.equal(service.tasks.get(fail.taskId).status, STATUS.failed);
  assert.match(sender.sent.at(-1).text, /no venía de los servidores de Linq/);
  assert.equal(f.calls.length, 1);
});

test("HTTP: signed Linq webhook with an image gets a FlowSight reply", async () => {
  const secret = "whsec_" + randomBytes(24).toString("base64");
  const f = fakeFetch({ [MEDIA_URL]: { body: PNG } });
  const { service, sender } = setup({ imageAnalyzer: new LinqImageAnalyzer({ runner: fakeRunner(), fetchImpl: f.impl }) });
  const server = createPocketServer({ service, webhookSecret: secret, appToken: "t".repeat(32), ownerId: "user-1", now: () => T0, trackUser: null });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    const rawBody = JSON.stringify(inbound([mediaPart()]));
    const headers = signWebhook({ id: "msg_1", timestamp: Math.floor(T0 / 1000), rawBody, secret });
    const res = await fetch(`http://127.0.0.1:${server.address().port}/webhooks/linq`, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: rawBody });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { outcome: "image_analyzed", duplicate: false });
    assert.match(sender.sent[0].text, /Recibo FS-/);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

// --- Optional: real FlowSight on this machine -----------------------------------

const FS_DIR = process.env.POCKET_FLOWSIGHT_DIR;
test("real FlowSight reads the sample receipt screen", { skip: !FS_DIR && "set POCKET_FLOWSIGHT_DIR to run FlowSight for real" }, async () => {
  const bytes = readFileSync(new URL("./fixtures/receipt_screen.png", import.meta.url));
  const report = await new FlowSightRunner({ dir: FS_DIR }).analyze({ bytes, ext: "png" });
  const { text } = summarizeFlowSight(report, { image: { ext: "png", sizeBytes: bytes.length } });
  assert.match(text, /Order #4821 confirmed/);
  assert.match(text, /Track package/);
  assert.equal(report.deterministic, true);
  assert.equal(join(FS_DIR, "flowsight_screen.py").length > 0, true);
});
