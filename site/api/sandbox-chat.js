// Vercel Serverless Proxy -> ISyPocket Public Bubblewrap Sandbox chat
export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    return res.status(405).json({ error: "method_not_allowed" });
  }

  const upstream = (process.env.POCKET_SANDBOX_UPSTREAM || "").trim().replace(/\/+$/, "");
  const secret = (process.env.POCKET_SANDBOX_SECRET || "").trim();
  if (!upstream || !secret) {
    return res.status(503).json({
      error: "unconfigured",
      message: "El proxy del sandbox público aún no está configurado en Vercel.",
    });
  }

  let body;
  try {
    body = typeof req.body === "string" ? JSON.parse(req.body) : req.body;
  } catch {
    return res.status(400).json({ error: "bad_json" });
  }
  if (!body || typeof body.sessionId !== "string" || !/^[a-f0-9]{32}$/.test(body.sessionId)) {
    return res.status(400).json({ error: "invalid_session", message: "Inicia una sesión nueva." });
  }
  const payload = { sessionId: body.sessionId, operation: body.operation };
  if (body.operation === "decision") {
    payload.approvalId = body.approvalId;
    payload.decision = body.decision;
  } else if (body.operation === "file") {
    payload.filePath = body.filePath;
  } else {
    const message = typeof body.message === "string" ? body.message.trim() : "";
    if (!message || message.length > 1200) {
      return res.status(400).json({ error: "invalid_message", message: "Escribe un mensaje de hasta 1200 caracteres." });
    }
    payload.message = message;
    payload.history = Array.isArray(body.history) ? body.history.slice(-6) : [];
  }

  const isQuickTunnel = new URL(upstream).hostname.endsWith(".trycloudflare.com");
  const stream = !isQuickTunnel && req.headers.accept === "text/event-stream" && body.operation !== "file";
  const fwd = String(req.headers["x-forwarded-for"] || req.socket?.remoteAddress || "visitor").split(",")[0].trim();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 57_000);

  try {
    const r = await fetch(`${upstream}/api/public/workbench`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "accept": stream ? "text/event-stream" : "application/json",
        "x-pocket-public-key": secret,
        "x-forwarded-for": fwd,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    if (stream && r.ok && r.headers.get("content-type")?.startsWith("text/event-stream") && r.body) {
      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("X-Accel-Buffering", "no");
      res.on("close", () => controller.abort());
      for await (const chunk of r.body) {
        if (res.destroyed) break;
        res.write(chunk);
      }
      return res.end();
    }
    const data = await r.json().catch(() => ({ error: "bad_upstream_json" }));
    return res.status(r.status).json(data);
  } catch (err) {
    if (res.headersSent || res.destroyed) return res.end();
    const isAbort = err?.name === "AbortError";
    return res.status(isAbort ? 504 : 503).json({
      error: isAbort ? "timeout" : "upstream_unreachable",
      message: isAbort
        ? "El agente tardó demasiado en responder. Intenta con una tarea más corta."
        : "No se pudo conectar al sandbox bubblewrap en el host en este momento.",
    });
  } finally {
    clearTimeout(timer);
  }
}
