// FlowSight bridge: run FlowSight's one-shot screen analysis on an image and turn it into a short chat reply.
// FlowSight is read-only: it never clicks, and its VLM escalation stays off here (FLOWSIGHT_VLM_ENABLED=0).
// The image is written to a private temp dir (0700/0600) under a name we choose, and deleted afterwards.
import { execFile } from "node:child_process";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fetchLinqImage, MediaError, DEFAULT_MEDIA_HOSTS, MAX_IMAGE_BYTES } from "./linq_media.mjs";

export class FlowSightError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const SAFE_ENV_KEYS = ["PATH", "HOME", "LANG", "LC_ALL", "VIRTUAL_ENV", "PYTHONPATH"];

export class FlowSightRunner {
  constructor({ dir, python = "python3", timeoutMs = 45_000, maxOutputBytes = 4 * 1024 * 1024, execFileImpl = execFile, env = process.env } = {}) {
    if (!dir) throw new Error("FlowSightRunner needs the FlowSight folder");
    Object.assign(this, { dir, python, timeoutMs, maxOutputBytes, execFileImpl });
    this.script = join(dir, "flowsight_screen.py");
    this.env = { FLOWSIGHT_VLM_ENABLED: "0", PYTHONDONTWRITEBYTECODE: "1" };
    for (const k of SAFE_ENV_KEYS) if (env[k] !== undefined) this.env[k] = env[k];
  }

  available() {
    return existsSync(this.script);
  }

  #exec(args) {
    return new Promise((resolve, reject) => {
      this.execFileImpl(this.python, args, { cwd: this.dir, env: this.env, timeout: this.timeoutMs, maxBuffer: this.maxOutputBytes, windowsHide: true }, (err, stdout) => {
        if (err) {
          const code = err.killed || err.signal === "SIGTERM" ? "timeout" : "failed";
          return reject(new FlowSightError(code, "FlowSight did not finish"));
        }
        resolve(String(stdout ?? ""));
      });
    });
  }

  /** Run `flowsight_screen.py -i <image> --one-shot --canonical --json` and return the parsed report. */
  async analyze({ bytes, ext }) {
    if (!/^(png|jpg|webp|gif)$/.test(ext ?? "")) throw new FlowSightError("bad_ext", "Unsupported image type");
    const work = await mkdtemp(join(tmpdir(), "isypocket-flowsight-"));
    try {
      const file = join(work, `image.${ext}`);
      await writeFile(file, bytes, { mode: 0o600 });
      const out = await this.#exec([this.script, "-i", file, "--one-shot", "--canonical", "--json"]);
      let report;
      try { report = JSON.parse(out); } catch { throw new FlowSightError("bad_output", "FlowSight output was not JSON"); }
      if (report?.schema !== "flowsight-screen-v1") throw new FlowSightError("bad_output", "Unexpected FlowSight schema");
      return report;
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  }
}

const clip = (s, n) => {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

const POLARITY = { dark: "oscuro", light: "claro", mixed: "mixto" };
const KIND = {
  "accent-control": "botón",
  "input-or-bar-box": "botón o campo",
  "bordered-control": "control con borde",
  badge: "etiqueta",
  "card-or-dialog": "tarjeta o ventana",
  "image-region": "imagen",
};

/**
 * Short chat reply from a FlowSight report. Keeps what FlowSight measured apart from what it infers.
 * Returns { text, receiptCode, facts } where facts is a compact record for the task's evidence.
 */
export function summarizeFlowSight(report, { image = {}, maxLines = 6, maxChars = 1500 } = {}) {
  const a = report?.artifacts ?? {};
  const [w, h] = Array.isArray(report?.full_size) ? report.full_size : [null, null];
  const ocrItems = Array.isArray(a.ocr?.items) ? a.ocr.items : [];
  const observed = ocrItems.filter((i) => i?.status === "OCR_OBSERVED" && clip(i.text, 80));
  const uncertain = ocrItems.filter((i) => i?.status === "OCR_UNCERTAIN" && clip(i.text, 80));
  const controls = Array.isArray(a.controls?.controls) ? a.controls.controls : [];
  const totalControls = Number(a.controls?.total_detected ?? controls.length) || 0;
  const vc = Array.isArray(report?.vision_complement) ? report.vision_complement : [];
  const graphic = vc.filter((v) => v?.reason === "graphic_region");
  const theme = a.theme ?? {};

  const measured = [];
  if (theme.polarity) {
    const pct = theme.polarity === "light" ? theme.light_pct : theme.dark_pct;
    const accent = theme.accent_colors?.[0]?.hex;
    measured.push(`Fondo ${POLARITY[theme.polarity] ?? theme.polarity}${Number.isFinite(pct) ? ` (${Math.round(pct)}% de la imagen)` : ""}${accent ? `, color de acento ${accent}` : ""}.`);
  }
  if (observed.length) {
    measured.push(`Texto leído (${observed.length} ${observed.length === 1 ? "línea" : "líneas"}):`);
    for (const item of observed.slice(0, maxLines)) measured.push(`  "${clip(item.text, 80)}"`);
    if (observed.length > maxLines) measured.push(`  y ${observed.length - maxLines} más.`);
  } else {
    measured.push("No leí texto claro. Eso no prueba que no haya texto.");
  }
  if (totalControls) measured.push(`${totalControls} ${totalControls === 1 ? "caja de color detectada" : "cajas de color detectadas"}.`);

  const inferred = [];
  const named = controls.filter((c) => clip(c.text, 40)).slice(0, 3);
  for (const c of named) inferred.push(`"${clip(c.text, 40)}" parece ${KIND[c.kind] ?? "un control"}.`);
  if (uncertain.length) inferred.push(`${uncertain.length} ${uncertain.length === 1 ? "lectura dudosa" : "lecturas dudosas"} (p. ej. "${clip(uncertain[0].text, 30)}").`);
  if (graphic.length) inferred.push(`${graphic.length} ${graphic.length === 1 ? "zona gráfica" : "zonas gráficas"} sin texto legible; lo que muestran no está demostrado.`);
  if (!observed.length && !totalControls) inferred.push("Parece una foto o un dibujo. FlowSight describe mejor capturas de pantalla.");

  const contentSha = String(report?.content_sha256 ?? "");
  const receiptCode = `FS-${contentSha.slice(0, 8) || "sinhuella"}`;
  const kb = Number.isFinite(image.sizeBytes) ? `, ${Math.max(1, Math.round(image.sizeBytes / 1024))} KB` : "";
  const header = `FlowSight · imagen ${w && h ? `${w}×${h}` : ""}${image.ext ? ` ${image.ext.toUpperCase()}` : ""}${kb}`.replace(/\s+/g, " ").trim();
  const lines = [header, "", "Medido:", ...measured.map((l) => (l.startsWith("  ") ? l : `• ${l}`))];
  if (inferred.length) lines.push("", "Inferido:", ...inferred.map((l) => `• ${l}`));
  lines.push("", `Recibo ${receiptCode}${image.sha256 ? ` · imagen ${image.sha256.slice(0, 8)}` : ""}`);
  let text = lines.join("\n");
  if (text.length > maxChars) text = `${text.slice(0, maxChars - 1)}…`;

  return {
    text,
    receiptCode,
    facts: {
      width: w,
      height: h,
      ocrObserved: observed.length,
      ocrUncertain: uncertain.length,
      controls: totalControls,
      graphicRegions: graphic.length,
      contentSha256: contentSha || null,
      deterministic: report?.deterministic === true,
    },
  };
}

const MEDIA_MESSAGES = {
  not_image: "Recibí un archivo que no es imagen. Por ahora solo leo imágenes PNG, JPG, WebP o GIF.",
  unsupported_format: "Recibí la imagen, pero ese formato (por ejemplo HEIC) aún no lo leo. Manda una captura de pantalla o un JPG.",
  too_large: "La imagen pesa demasiado para leerla. Manda una captura más ligera.",
  host_not_allowed: "No descargué la imagen porque no venía de los servidores de Linq.",
};

/** Download a Linq image and run it through FlowSight. Never throws: returns { ok, text, ... }. */
export class LinqImageAnalyzer {
  constructor({ runner, fetchImpl = fetch, allowedHosts = DEFAULT_MEDIA_HOSTS, maxBytes = MAX_IMAGE_BYTES, timeoutMs = 15_000 }) {
    if (!runner) throw new Error("LinqImageAnalyzer needs a FlowSight runner");
    Object.assign(this, { runner, fetchImpl, allowedHosts, maxBytes, timeoutMs });
  }

  async analyze(media) {
    let image;
    try {
      image = await fetchLinqImage(media, { fetchImpl: this.fetchImpl, allowedHosts: this.allowedHosts, maxBytes: this.maxBytes, timeoutMs: this.timeoutMs });
    } catch (err) {
      const code = err instanceof MediaError ? err.code : "network";
      return { ok: false, stage: "download", code, text: MEDIA_MESSAGES[code] ?? "No pude descargar la imagen. Si tardaste más de una hora, mándala otra vez." };
    }
    let report;
    try {
      report = await this.runner.analyze(image);
    } catch (err) {
      const code = err instanceof FlowSightError ? err.code : "failed";
      return { ok: false, stage: "flowsight", code, imageSha256: image.sha256, text: "Descargué la imagen, pero FlowSight no pudo leerla. No se hizo nada más." };
    }
    const summary = summarizeFlowSight(report, { image });
    return { ok: true, text: summary.text, receiptCode: summary.receiptCode, facts: summary.facts, imageSha256: image.sha256, imageType: image.type, sizeBytes: image.sizeBytes };
  }
}
