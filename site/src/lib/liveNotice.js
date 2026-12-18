// The banner that tells visitors where the live agent stands.
// Feedback from Merry Shipmas (v5): with the live agent paused, visitors could only
// try replays and examples and wanted to know when it comes back.
// There is no return date, so the note says so instead of guessing one, and the page
// itself is the "waitlist": it re-checks every 15 seconds and says so when the agent is back.
// Nothing here stores or sends anything about the visitor.

export const RECHECK_SECONDS = 15;

// "paused" while the agent is off, "back" once it returns during this visit,
// null when there is nothing to say (still checking, or live since the page opened).
export function liveNoticeState(previous, current) {
  if (current === "paused") return "paused";
  if (current === "live" && (previous === "paused" || previous === "back")) return "back";
  return null;
}

export function liveNoticeCopy(state, { english = false, simple = false, examplesReady = true } = {}) {
  const t = (es, en) => english ? en : es;
  if (state === "back") {
    return {
      title: t("El agente en vivo volvió", "The live agent is back"),
      body: simple
        ? t("Ya puedes pedirle tu propia app. Te pide permiso antes de crear algo.",
          "You can ask it for your own app now. It asks for your OK before it creates anything.")
        : t("Ya puedes escribirle tu propia solicitud en el chat.",
          "You can write your own request in the chat now."),
      action: t("Ir al chat", "Go to the chat"),
    };
  }
  if (state !== "paused") return null;
  return {
    title: t("El agente en vivo está en pausa", "The live agent is paused"),
    body: examplesReady
      ? t("Aún no tiene fecha de regreso. Mientras tanto, cada plantilla tiene una repetición guardada con el mismo paso de permiso, y puedes pedir cambios, descargar tu app y correr los ejemplos listos.",
        "There’s no return date yet. Meanwhile, each template has a saved replay with the same approval step, and you can ask for changes, download your app and run the ready-made examples.")
      : t("Aún no tiene fecha de regreso. Mientras tanto, cada plantilla tiene una repetición guardada con el mismo paso de permiso, y puedes pedir cambios y descargar tu app.",
        "There’s no return date yet. Meanwhile, each template has a saved replay with the same approval step, and you can ask for changes and download your app."),
    when: t(`¿Cómo sabrás que volvió? Deja esta página abierta: se revisa sola cada ${RECHECK_SECONDS} segundos y te avisa aquí mismo, sin registrarte ni dejar tu correo.`,
      `How will you know it’s back? Keep this page open: it checks every ${RECHECK_SECONDS} seconds and tells you right here, with no sign-up and no email.`),
  };
}
