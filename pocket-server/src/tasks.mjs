// Task service: the only place that decides whether something may run.
// Rules (see PLAN.md, G2):
//  - each Linq event is handled once (dedupe by event_id)
//  - the sender must be a linked identity; the device must belong to that identity
//  - one action from a closed catalogue, planned once
//  - nothing runs without a one-time human approval that has not expired
//  - "completed" requires evidence; anything else is failed/unknown
//  - per-sender rate limit
import { randomUUID } from "node:crypto";
import { CATALOG } from "./planner.mjs";
import { DeviceOfflineError } from "./device.mjs";

export const STATUS = Object.freeze({
  awaiting: "awaiting_approval",
  running: "running",
  queued: "queued_offline",
  completed: "completed",
  denied: "denied",
  failed: "failed",
});

export class TaskError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

export class TaskService {
  constructor({ identities, devices, planner, sender, vault = null, chatResponder = null, imageAnalyzer = null, now = () => Date.now(), approvalTtlMs = 5 * 60_000, rateLimit = { max: 5, windowMs: 60_000 }, maxEvents = 5000, autoApproveReads = false, maxEventAgeMs = null }) {
    Object.assign(this, { identities, devices, planner, sender, vault, chatResponder, imageAnalyzer, now, approvalTtlMs, rateLimit, maxEvents, autoApproveReads, maxEventAgeMs });
    this.tasks = new Map();
    this.seenEvents = new Map(); // eventId -> result
    this.inFlightEvents = new Map(); // eventId -> Promise<result>
    this.recent = new Map(); // sender -> [timestamps]
    this.pendingUnlocks = new Map(); // userId -> { id, expiresAt, chatId }
    this.lastChatByUser = new Map(); // userId -> last known chatId (for proactive heartbeat/subagent pushes)
    this.chatCounter = 1000;
    this.log = []; // audit, no message text
  }

  async #notify(chatId, text) {
    if (chatId) await this.sender.send(chatId, text); // app-originated requests have no chat
  }

  /** A request typed in the app's composer. Same rules as iMessage; sender = the owner's linked handle. */
  async submitFromApp({ userId, text }) {
    const entry = [...this.identities.entries()].find(([, id]) => id.userId === userId);
    if (!entry) throw new TaskError("not_linked", "User has no linked identity");
    const trimmed = String(text ?? "").trim().slice(0, 500);
    if (!trimmed) throw new TaskError("empty", "Empty request");
    return this.handleInbound({ eventId: `app-${randomUUID()}`, chatId: null, sender: entry[0], text: trimmed, channel: "app" });
  }

  audit(type, fields = {}) {
    this.log.push({ at: new Date(this.now()).toISOString(), type, ...fields });
  }

  /** Handle a parsed inbound message. Idempotent per eventId (including concurrent in-flight retries). */
  async handleInbound(msg) {
    if (!msg?.eventId) throw new TaskError("bad_event", "Event without id");
    if (this.seenEvents.has(msg.eventId)) {
      this.audit("duplicate_event", { eventId: msg.eventId });
      return { duplicate: true, ...this.seenEvents.get(msg.eventId) };
    }
    if (this.inFlightEvents.has(msg.eventId)) {
      this.audit("duplicate_inflight_event", { eventId: msg.eventId });
      const res = await this.inFlightEvents.get(msg.eventId);
      return { duplicate: true, ...res };
    }
    if (this.maxEventAgeMs && msg.createdAt) {
      const createdMs = Date.parse(msg.createdAt);
      if (Number.isFinite(createdMs) && this.now() - createdMs > this.maxEventAgeMs) {
        const staleRes = { outcome: "stale_ignored" };
        this.seenEvents.set(msg.eventId, staleRes);
        this.audit("stale_event_ignored", { eventId: msg.eventId });
        return staleRes;
      }
    }
    const work = this.#handleNew(msg);
    this.inFlightEvents.set(msg.eventId, work);
    try {
      const result = await work;
      this.seenEvents.set(msg.eventId, result);
      if (this.seenEvents.size > this.maxEvents) this.seenEvents.delete(this.seenEvents.keys().next().value);
      return result;
    } finally {
      this.inFlightEvents.delete(msg.eventId);
    }
  }

  async #handleNew(msg) {
    const identity = this.identities.get(msg.sender);
    if (!identity) {
      // No reply: answering unknown numbers would spend sandbox contacts and invite spam.
      this.audit("unlinked_sender", { eventId: msg.eventId });
      return { outcome: "unlinked" };
    }
    if (msg.chatId) this.lastChatByUser.set(identity.userId, msg.chatId);

    // Emergency lock command bypasses rate limit so the owner can always lock YOLO immediately
    if (this.vault && msg.channel !== "app") {
      const lower = String(msg.text ?? "").trim().toLowerCase();
      if (/^(bloquea|bloquear|lock|cerrar yolo|desactivar yolo|salir de yolo)$/.test(lower)) {
        this.pendingUnlocks.delete(identity.userId);
        this.vault.lockYolo();
        this.audit("yolo_locked", { userId: identity.userId });
        await this.#notify(msg.chatId, "Modo YOLO bloqueado. Las acciones sensibles volverán a pedir tu frase secreta.");
        return { outcome: "yolo_locked" };
      }
    }

    if (!this.#allow(msg.sender)) {
      this.audit("rate_limited", { userId: identity.userId });
      await this.#notify(msg.chatId, "Vas muy rápido. Espera un minuto y vuelve a escribir.");
      return { outcome: "rate_limited" };
    }

    // START is a linked sender's introduction, never a task or a passphrase.
    if (msg.chatId && msg.channel !== "app" && /^start$/i.test(String(msg.text ?? "").trim())) {
      if (this.devices.get(identity.deviceId)?.owner !== identity.userId) {
        await this.#notify(msg.chatId, "No encuentro un iPhone tuyo vinculado.");
        return { outcome: "no_device" };
      }
      await this.#notify(msg.chatId, [
        'ISyPocket · Envía «Crea una nota "Demo"». Revisa el plan en la app y aprueba una vez para recibir el recibo.',
        'Send “Create a note called Demo”. Review the plan in the app and approve once to get your receipt.',
      ].join("\n"));
      return { outcome: "introduced" };
    }

    // An image from a linked sender goes to FlowSight (read-only analysis), never to the planner.
    if (msg.channel !== "app" && Array.isArray(msg.media) && msg.media.length) {
      const images = msg.media.filter((m) => String(m.mimeType ?? "").startsWith("image/"));
      if (this.imageAnalyzer && images.length) return this.#handleImage(identity, msg, images);
      if (!String(msg.text ?? "").trim()) {
        this.audit("media_ignored", { userId: identity.userId, reason: images.length ? "analyzer_off" : "not_image" });
        await this.#notify(msg.chatId, images.length
          ? "Recibí tu imagen, pero la lectura de imágenes está apagada en este servidor."
          : "Recibí un archivo, pero por ahora solo leo imágenes.");
        return { outcome: "media_ignored" };
      }
    }

    // --- Vault RSA + YOLO flow (never stores or logs passphrases) ---
    if (this.vault && msg.channel !== "app") {
      const lower = String(msg.text ?? "").trim().toLowerCase();

      // 2) Pending YOLO unlock verification via RSA-OAEP envelope
      const pendingUnlock = this.pendingUnlocks.get(identity.userId);
      if (pendingUnlock) {
        if (this.now() > pendingUnlock.expiresAt) {
          this.pendingUnlocks.delete(identity.userId);
        } else {
          const envelope = this.vault.sealPassphrase({ passphrase: msg.text, purpose: "unlock_yolo", approvalId: pendingUnlock.id });
          const check = this.vault.verifyEnvelope(envelope, { expectedPurpose: "unlock_yolo", expectedApprovalId: pendingUnlock.id });
          if (check.ok) {
            this.pendingUnlocks.delete(identity.userId);
            this.audit("yolo_unlocked_rsa", { userId: identity.userId, fp: check.rsaFingerprint });
            const rotWarn = check.needsRotationSoon ? " Aviso: tu frase vence pronto, renuévala en la consola o setup." : "";
            const mins = Math.max(1, Math.round(this.vault.yoloTtlMs / 60_000));
            await this.#notify(
              msg.chatId,
              `Clave verificada (RSA). Modo YOLO / Full Sandbox activo por ${mins} min (escribe "bloquea" para cerrarlo). Por seguridad, borra de este chat el mensaje con tu frase secreta.${rotWarn}`,
            );
            return { outcome: "yolo_unlocked", rsaVerified: true };
          }
          this.audit("vault_verify_failed", { userId: identity.userId, code: check.code });
          if (check.code === "locked" || check.code === "passphrase_expired") this.pendingUnlocks.delete(identity.userId);
          await this.#notify(msg.chatId, `${check.reason} (Por seguridad, borra el mensaje si escribiste tu clave.)`);
          return { outcome: "vault_denied", code: check.code };
        }
      }

      // 3) Request to unlock YOLO / Full Access mode
      if (/(activa(r)?\s+(el\s+)?modo\s+yolo|modo\s+yolo|full\s*access|desbloquea(r)?\s+yolo)/.test(lower)) {
        if (!this.vault.isConfigured()) {
          await this.#notify(msg.chatId, "Primero configura tu frase secreta (y cada cuántos días rotarla) con npm run setup o en la Consola ISyPocket.");
          return { outcome: "vault_not_configured" };
        }
        if (this.vault.isExpired()) {
          await this.#notify(msg.chatId, `Tu frase secreta venció (rotación cada ${this.vault.rotateDays} días). Renuévala en la Consola o con npm run setup antes de activar modo YOLO.`);
          return { outcome: "passphrase_expired" };
        }
        const unlockId = randomUUID();
        this.pendingUnlocks.set(identity.userId, { id: unlockId, expiresAt: this.now() + this.approvalTtlMs, chatId: msg.chatId });
        this.audit("yolo_challenge_issued", { userId: identity.userId });
        const mins = Math.round(this.approvalTtlMs / 60_000);
        await this.#notify(msg.chatId, `Para activar modo YOLO / Full Sandbox, responde con tu frase secreta en los próximos ${mins} min (se verificará cifrada por RSA-2048).`);
        return { outcome: "awaiting_yolo_passphrase" };
      }

      // 4) If user has a pending approval task and vault is configured, check if message is their RSA passphrase
      if (this.vault.isConfigured()) {
        const pendingTask = [...this.tasks.values()]
          .filter((t) => t.ownerId === identity.userId && t.status === STATUS.awaiting && t.approval && !t.approval.used && this.now() <= t.approval.expiresAt)
          .sort((a, b) => b.createdAt - a.createdAt)[0];
        if (pendingTask) {
          const envelope = this.vault.sealPassphrase({
            passphrase: msg.text,
            purpose: "approve",
            taskId: pendingTask.id,
            approvalId: pendingTask.approval.id,
          });
          const check = this.vault.verifyEnvelope(envelope, {
            expectedPurpose: "approve",
            expectedTaskId: pendingTask.id,
            expectedApprovalId: pendingTask.approval.id,
          });
          if (check.ok) {
            pendingTask.approval.used = true;
            this.audit("rsa_passphrase_approved", { taskId: pendingTask.id, fp: check.rsaFingerprint });
            const rotWarn = check.needsRotationSoon ? " Aviso: tu frase vence pronto, renuévala." : "";
            const done = await this.#run(pendingTask, {
              prefix: "Clave verificada (RSA). ",
              suffix: ` Por seguridad, borra de este chat el mensaje donde enviaste tu frase secreta.${rotWarn}`,
            });
            return { outcome: done.status, taskId: pendingTask.id, rsaVerified: true };
          }
          if (check.code === "passphrase_expired" || check.code === "locked") {
            this.audit("vault_verify_failed", { taskId: pendingTask.id, code: check.code });
            await this.#notify(msg.chatId, check.reason);
            return { outcome: "vault_denied", code: check.code };
          }
          // If it looks like a short single-line passphrase attempt (no new clear command), report wrong passphrase without logging it
          if (msg.text.trim().length <= 64 && !/^(qu[eé]|ver|revisa|busca|crea|abre|resume|lista)/i.test(msg.text.trim())) {
            this.audit("vault_verify_failed", { taskId: pendingTask.id, code: check.code });
            await this.#notify(msg.chatId, `${check.reason} (Por seguridad, borra el mensaje si escribiste tu clave.)`);
            return { outcome: "vault_denied", code: check.code };
          }
        }
      }
    }

    const device = this.devices.get(identity.deviceId);
    if (!device || device.owner !== identity.userId) {
      this.audit("device_not_owned", { userId: identity.userId });
      await this.#notify(msg.chatId, "No encuentro un iPhone tuyo vinculado.");
      return { outcome: "no_device" };
    }

    let action;
    try {
      action = await this.planner.plan(msg.text);
    } catch (err) {
      this.audit("planner_error", { userId: identity.userId, error: String(err.message).slice(0, 80) });
      await this.#notify(msg.chatId, "No pude entender el pedido ahora mismo. No se hizo nada.");
      return { outcome: "planner_error" };
    }

    const task = {
      id: randomUUID(),
      ownerId: identity.userId,
      deviceId: device.id,
      chatId: msg.chatId,
      channel: msg.channel ?? "iMessage",
      request: msg.text.slice(0, 200),
      createdAt: this.now(),
      steps: [{ at: this.now(), status: "received" }],
      action: null,
      approval: null,
      evidence: null,
      status: STATUS.denied,
      reason: null,
    };
    this.tasks.set(task.id, task);

    if (!action || !CATALOG[action.kind]) {
      const lowerReq = msg.text.toLowerCase();
      const forbiddenRisk = /(transfiere|transferir|paga|pagar|compra|comprar|manda\s+un\s+mensaje\s+a|env[ií]a\s+un\s+mensaje\s+a|borra\s+todo|rm\s+-rf)/.test(lowerReq);
      if (this.chatResponder && !forbiddenRisk) {
        try {
          const reply = await this.chatResponder.reply({ userId: identity.userId, text: msg.text });
          this.chatCounter += 1;
          task.action = { kind: "chat_reply", detail: "Conversación contextual" };
          task.evidence = {
            summary: reply,
            receiptCode: `CHAT-${this.chatCounter}`,
            recordedAt: new Date(this.now()).toISOString(),
            simulated: false,
            conversational: true,
          };
          this.#step(task, STATUS.completed);
          this.audit("chat_replied", { taskId: task.id });
          await this.#notify(msg.chatId, reply);
          return { outcome: "replied", taskId: task.id, reply };
        } catch (err) {
          this.audit("chat_error", { taskId: task.id, error: String(err?.message ?? err).slice(0, 80) });
        }
      }
      task.reason = forbiddenRisk
        ? "Acción bloqueada por política de seguridad."
        : "Ese pedido no está entre las acciones permitidas.";
      this.#step(task, STATUS.denied);
      this.audit("out_of_catalog", { taskId: task.id, forbiddenRisk });
      await this.#notify(
        msg.chatId,
        forbiddenRisk
          ? "Por seguridad tengo bloqueadas las transferencias, pagos, envíos de mensajes a terceros y borrados masivos. No se ejecutó nada."
          : "Todavía no puedo hacer eso. Puedo usar PocketMCP Hub (clima, tipo de cambio, leer URLs, salud RAM/CPU, disco, notas, recordatorios, GitHub, agente sandbox) o ver los servidores MCP activos.",
      );
      return { outcome: "denied", taskId: task.id };
    }

    task.action = action;
    if (this.vault?.isYoloActive()) {
      this.audit("yolo_auto_approved", { taskId: task.id, kind: action.kind });
      const done = await this.#run(task, { prefix: "[YOLO] " });
      return { outcome: done.status, taskId: task.id, yoloApproved: true };
    }
    if (this.autoApproveReads && CATALOG[action.kind]?.readOnly === true) {
      this.audit("auto_approved_read", { taskId: task.id, kind: action.kind });
      const done = await this.#run(task, { naturalRead: true });
      return { outcome: done.status, taskId: task.id, autoApproved: true };
    }
    task.approval = { id: randomUUID(), expiresAt: this.now() + this.approvalTtlMs, used: false };
    this.#step(task, STATUS.awaiting);
    this.audit("awaiting_approval", { taskId: task.id, kind: action.kind });
    const mins = Math.round(this.approvalTtlMs / 60000);
    const prompt = this.vault?.isConfigured()
      ? this.vault.isExpired()
        ? `Quieres: ${CATALOG[action.kind].title}. Tu frase secreta venció (rotación cada ${this.vault.rotateDays} días); renuévala o aprueba en ISyPocket en los próximos ${mins} min.`
        : `Quieres: ${CATALOG[action.kind].title}. Responde con tu frase secreta (verificación RSA) o apruébalo en ISyPocket en los próximos ${mins} min.`
      : `Quieres: ${CATALOG[action.kind].title}. Apruébalo en ISyPocket en los próximos ${mins} min.`;
    await this.#notify(msg.chatId, prompt);
    return { outcome: "awaiting_approval", taskId: task.id, approvalId: task.approval.id };
  }

  /** Human decision from the app. approve=true runs the action once. */
  async decide({ taskId, approvalId, userId, approve }) {
    const task = this.tasks.get(taskId);
    if (!task || task.ownerId !== userId) throw new TaskError("not_found", "Task not found");
    if (task.status !== STATUS.awaiting || !task.approval) throw new TaskError("not_pending", "Task is not waiting for approval");
    if (task.approval.used) throw new TaskError("approval_used", "Approval already used");
    if (task.approval.id !== approvalId) throw new TaskError("bad_approval", "Approval does not match");
    task.approval.used = true;

    if (this.now() >= task.approval.expiresAt) {
      task.reason = "El permiso venció antes de que lo aprobaras.";
      this.#step(task, STATUS.denied);
      this.audit("approval_expired", { taskId });
      return this.view(task);
    }
    if (!approve) {
      task.reason = "Lo denegaste.";
      this.#step(task, STATUS.denied);
      this.audit("human_denied", { taskId });
      await this.#notify(task.chatId, "Listo, no hice nada.");
      return this.view(task);
    }
    this.audit("human_approved", { taskId });
    return this.#run(task);
  }

  async #run(task, { prefix = "", suffix = "", naturalRead = false } = {}) {
    const device = this.devices.get(task.deviceId);
    if (!device || device.owner !== task.ownerId) {
      task.reason = "El iPhone ya no está vinculado.";
      this.#step(task, STATUS.failed);
      return this.view(task);
    }
    this.#step(task, STATUS.running);
    let result;
    try {
      result = await device.execute(task);
    } catch (err) {
      if (err instanceof DeviceOfflineError) {
        task.reason = "El iPhone no está conectado. Lo intento cuando vuelva.";
        this.#step(task, STATUS.queued);
        this.audit("device_offline", { taskId: task.id });
        return this.view(task);
      }
      result = { ok: false, reason: "Error inesperado del iPhone." };
    }
    if (result?.ok && result.evidence?.receiptCode) {
      task.evidence = result.evidence;
      task.reason = null;
      this.#step(task, STATUS.completed);
      this.audit("completed", { taskId: task.id, receipt: result.evidence.receiptCode });
      if (this.chatResponder) {
        this.chatResponder.remember(task.ownerId, "user", task.request);
        this.chatResponder.remember(task.ownerId, "assistant", result.evidence.summary);
      }
      const cleanSummary = String(result.evidence.summary ?? "").replace(/\.+$/, "").trim();
      const lead = naturalRead ? "" : "Hecho: ";
      await this.#notify(task.chatId, `${prefix}${lead}${cleanSummary}. Recibo ${result.evidence.receiptCode}.${suffix}`);
    } else {
      task.reason = result?.reason ?? "No hubo prueba de que se hiciera.";
      this.#step(task, STATUS.failed);
      this.audit("failed", { taskId: task.id });
      await this.#notify(task.chatId, `${prefix}No se pudo completar. No se hizo nada.${suffix}`);
    }
    return this.view(task);
  }

  /**
   * Read-only image analysis: one image per message, answered in the same chat.
   * Nothing runs on the device and nothing is planned, so no approval is asked.
   * The task keeps hashes and counts only, never the image, its URL or the text read from it.
   */
  async #handleImage(identity, msg, images) {
    const task = {
      id: randomUUID(),
      ownerId: identity.userId,
      deviceId: identity.deviceId,
      chatId: msg.chatId,
      channel: msg.channel ?? "iMessage",
      request: images.length > 1 ? `Imagen (1 de ${images.length})` : "Imagen",
      createdAt: this.now(),
      steps: [{ at: this.now(), status: "received" }],
      action: { kind: "image_analysis", detail: "FlowSight, solo lectura" },
      approval: null,
      evidence: null,
      status: STATUS.running,
      reason: null,
    };
    this.tasks.set(task.id, task);
    this.#step(task, STATUS.running);
    let result;
    try {
      result = await this.imageAnalyzer.analyze(images[0]);
    } catch {
      result = { ok: false, stage: "analyzer", code: "failed", text: "No pude leer la imagen. No se hizo nada más." };
    }
    if (!result?.ok) {
      task.reason = `No se pudo leer la imagen (${result?.code ?? "failed"}).`;
      this.#step(task, STATUS.failed);
      this.audit("image_failed", { taskId: task.id, stage: result?.stage ?? "analyzer", code: result?.code ?? "failed" });
      await this.#notify(msg.chatId, result?.text ?? "No pude leer la imagen.");
      return { outcome: "image_failed", taskId: task.id, code: result?.code ?? "failed" };
    }
    const extra = images.length > 1 ? `\n(Leí la primera de ${images.length} imágenes. Manda una por mensaje.)` : "";
    task.evidence = {
      summary: `FlowSight leyó la imagen: ${result.facts?.ocrObserved ?? 0} líneas de texto, ${result.facts?.controls ?? 0} cajas de color.`,
      receiptCode: result.receiptCode,
      recordedAt: new Date(this.now()).toISOString(),
      simulated: false,
      imageSha256: result.imageSha256,
      contentSha256: result.facts?.contentSha256 ?? null,
      facts: result.facts,
    };
    this.#step(task, STATUS.completed);
    this.audit("image_analyzed", { taskId: task.id, receiptCode: result.receiptCode });
    await this.#notify(msg.chatId, `${result.text}${extra}`);
    return { outcome: "image_analyzed", taskId: task.id, receiptCode: result.receiptCode };
  }

  /** Retry tasks that were approved while the device was offline. */
  async retryQueued() {
    const out = [];
    for (const task of this.tasks.values()) {
      if (task.status === STATUS.queued) out.push(await this.#run(task));
    }
    return out;
  }

  #allow(sender) {
    const t = this.now();
    const list = (this.recent.get(sender) ?? []).filter((x) => t - x < this.rateLimit.windowMs);
    if (list.length >= this.rateLimit.max) { this.recent.set(sender, list); return false; }
    list.push(t);
    this.recent.set(sender, list);
    return true;
  }

  #step(task, status) {
    task.status = status;
    task.steps.push({ at: this.now(), status });
  }

  /** Public shape for the app; never includes chat ids or approval ids of others. */
  view(task) {
    return {
      id: task.id,
      request: task.request,
      status: task.status,
      action: task.action,
      approval: task.approval && task.status === STATUS.awaiting ? { id: task.approval.id, expiresAt: new Date(task.approval.expiresAt).toISOString() } : null,
      evidence: task.evidence,
      reason: task.reason,
      steps: task.steps.map((s) => ({ at: new Date(s.at).toISOString(), status: s.status })),
    };
  }

  snapshot(userId) {
    return [...this.tasks.values()].filter((t) => t.ownerId === userId).sort((a, b) => b.createdAt - a.createdAt).map((t) => this.view(t));
  }
}
