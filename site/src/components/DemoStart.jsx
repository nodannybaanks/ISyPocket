import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, BellRing, Check, Copy, MessageCircle, PauseCircle, PlayCircle, Smartphone, Terminal, X } from "lucide-react";
import { liveNoticeCopy, liveNoticeState } from "../lib/liveNotice";
import { TEMPLATE_PATHS, templateFromPath } from "../data/starterTemplates";
import LuxorPrimes from "./LuxorPrimes";
import RecordedSandboxRun from "./RecordedSandboxRun";
import { TemplatePanel, TemplatePicker } from "./StarterTemplates";

const demoPaths = ["sandbox-luxor", "sandbox-chat", "sandbox-recording", "imessage"];
const paths = [...TEMPLATE_PATHS, ...demoPaths];

function currentPath() {
  const hash = window.location.hash.slice(1);
  return paths.includes(hash) ? hash : "";
}

// Where the live agent stands: paused (no date, what works meanwhile, how you'll know)
// or back, when it returns while the page is open.
function LiveNotice({ english, simple, chatState, examplesReady }) {
  const [notice, setNotice] = useState(null);
  const [dismissed, setDismissed] = useState(false);
  useEffect(() => {
    setNotice((previous) => liveNoticeState(previous, chatState));
  }, [chatState]);
  useEffect(() => { if (notice === "paused") setDismissed(false); }, [notice]);
  const copy = liveNoticeCopy(notice, { english, simple, examplesReady });
  if (!copy || (notice === "back" && dismissed)) return null;
  const t = (es, en) => english ? en : es;
  const Icon = notice === "back" ? BellRing : PauseCircle;
  return (
    <aside className="live-notice" data-state={notice} role="status" aria-live="polite">
      <Icon size={20} aria-hidden="true" />
      <div>
        <strong>{copy.title}</strong>
        <p>{copy.body}</p>
        {copy.when && <p className="live-notice-when">{copy.when}</p>}
        {copy.action && <a href="#sandbox-chat">{copy.action}</a>}
      </div>
      {notice === "back" && <button type="button" className="live-notice-close" onClick={() => setDismissed(true)}
        aria-label={t("Cerrar aviso", "Close notice")}><X size={16} /></button>}
    </aside>
  );
}

function MessagesGuide({ english }) {
  const [copied, setCopied] = useState(false);
  const [manual, setManual] = useState(false);
  const t = (es, en) => english ? en : es;
  const number = import.meta.env.VITE_PUBLIC_LINQ_NUMBER?.trim();
  const hasNumber = /^\+[1-9]\d{7,14}$/.test(number || "");
  async function copyStart() {
    try {
      await navigator.clipboard.writeText("START");
      setCopied(true);
    } catch {
      setManual(true);
    }
  }
  return (
    <section className="messages-guide">
      <h2>{t("Desde Mensajes en tu iPhone", "From Messages on your iPhone")}</h2>
      <p>{t("Solo funciona con un remitente vinculado. Instalar la app por sí solo no vincula tu número.",
        "Only linked senders can use this line. Installing the app alone won’t link your number.")}</p>
      <ol>
        <li>{t("Desde tu número vinculado, envía ", "From your linked number, send ")}<code>START</code>
          {t(" por iMessage a ", " via iMessage to ")}
          {hasNumber ? <strong>{number}</strong> : t("la línea de Linq que te dio el organizador de la prueba", "the Linq number your test host gave you")}.</li>
        <li>{t('Espera la bienvenida y envía «Crea una nota "Demo"».', 'Wait for the welcome, then send “Create a note called Demo”.')}</li>
        <li>{t("En la app ISyPocket vinculada, revisa el plan, aprueba una vez y consulta el recibo en Mensajes.",
          "In the paired ISyPocket app, review the plan and approve once. Check Messages for your receipt.")}</li>
      </ol>
      {hasNumber
        ? <a className="fire-btn" href={`sms:${number}?body=START`}>{t("Abrir START en Mensajes", "Open START in Messages")}</a>
        : <button className="copy-btn" type="button" onClick={copyStart}>
          {copied ? <Check size={16} /> : <Copy size={16} />}
          {copied ? t("START copiado", "START copied") : t("Copiar START", "Copy START")}
        </button>}
      {manual && <p role="status">{t("Escribe START en Mensajes.", "Type START in Messages.")}</p>}
      <p>{t("¿Sin vincular? Puedes probar la web sin instalar nada.", "Not linked? Try the web demo without installing anything.")}</p>
    </section>
  );
}

export default function DemoStart({ english, simple = false, chatReady, checking, onAskAgent, children }) {
  const t = (es, en) => english ? en : es;
  const [active, setActive] = useState(currentPath);
  const [luxor, setLuxor] = useState("checking");
  const panel = useRef(null);

  useEffect(() => {
    const onHash = () => setActive(currentPath());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    if (!active) return;
    panel.current.focus({ preventScroll: true });
    panel.current.scrollIntoView({ block: "start" });
  }, [active]);

  // With no choice yet, show something right under the options without scrolling.
  // Simple mode opens the first template; technical mode opens the live Luxor run,
  // or the recording when Luxor is unavailable.
  const fallback = simple ? TEMPLATE_PATHS[0] : luxor === "offline" ? "sandbox-recording" : "sandbox-luxor";
  const shown = active || fallback;
  const template = templateFromPath(shown);
  const chatState = checking ? "checking" : chatReady ? "live" : "paused";

  const live = t("En vivo", "Live");
  const wait = t("Comprobando", "Checking");
  const luxorState = luxor === "ready" ? live : luxor === "checking" ? wait : t("Sin cupo o conexión", "Unavailable");
  const chatLabel = chatState === "checking" ? wait : chatState === "live" ? live
    : simple ? t("En pausa", "Paused") : t("Chat en pausa", "Chat paused");
  const routes = simple ? [
    [Terminal, t("Probar un ejemplo listo", "Try a ready-made example"),
      t("Elige un ejemplo y deja que corra una vez en una computadora temporal.", "Pick an example and let it run once on a temporary computer."), luxorState],
    [MessageCircle, t("Pedirle algo al agente", "Ask the agent for something"),
      chatState === "paused"
        ? t("El agente en vivo está en pausa. Mientras, prueba un ejemplo.", "The live agent is paused. Try an example meanwhile.")
        : t("Escribe lo que quieres. Te pide permiso antes de cada paso.", "Write what you want. It asks before each step."), chatLabel],
    [PlayCircle, t("Ver cómo funciona", "See how it works"),
      t("Una prueba ya hecha, paso a paso, sin ejecutar nada.", "A finished run, step by step, without running anything."), t("Grabación", "Replay")],
    [Smartphone, t("Usarlo desde iMessage", "Use it from iMessage"),
      t("Para quien ya vinculó su número.", "For people who already linked their number."), t("Vinculación previa", "Linked only")],
  ] : [
    [Terminal, t("Ejecutar Python en Luxor", "Run Python on Luxor"),
      t("Elige uno de 4 ejemplos, revisa el código y aprueba una ejecución.", "Pick one of 4 examples, review the code and approve one run."), luxorState],
    [MessageCircle, t("Chatear con el agente", "Chat with the agent"),
      chatState === "paused"
        ? t("El chat en vivo está en pausa. Mientras tanto, prueba Luxor o la grabación.", "Live chat is paused for now. Try Luxor or the replay meanwhile.")
        : t("Escribe tu propia solicitud en el chat de Bubblewrap.", "Write your own request in the Bubblewrap chat."), chatLabel],
    [PlayCircle, t("Ver una ejecución grabada", "Watch a recorded run"),
      t("Recorre el plan, los permisos y el recibo sin ejecutar código.", "See the plan, approvals and receipt without running code."), t("Grabación", "Replay")],
    [Smartphone, t("Empezar por iMessage", "Start in iMessage"),
      t("Envía START y aprueba una nota en la app para iPhone.", "Text START and approve a note in the iPhone app."), t("Vinculación previa", "Linked only")],
  ];

  const routeNav = (
    <nav className={`demo-routes${simple ? " compact" : ""}`} aria-label={t("Elegir una prueba", "Choose a demo")}>
      <h2>{simple ? t("O pruébalo de otra forma", "Or try it another way") : t("Empieza aquí", "Start here")}</h2>
      {routes.map(([Icon, title, description, state], i) => (
        <a key={demoPaths[i]} href={`#${demoPaths[i]}`} aria-current={shown === demoPaths[i] ? "location" : undefined}>
          <Icon size={21} aria-hidden="true" />
          <span className="demo-label"><strong>{title}</strong>
            <span className="demo-state" data-live={state === live}
              data-state={demoPaths[i] === "sandbox-chat" && chatState === "paused" ? "paused" : undefined}>{state}</span>
            <span className="demo-description">{description}</span>
          </span>
          {!simple && <ArrowDown size={17} aria-hidden="true" />}
        </a>
      ))}
    </nav>
  );
  const picker = <TemplatePicker english={english} current={template?.id} />;

  return (
    <section id="sandbox-vivo" className={`demo-start${simple ? " is-simple" : ""}`}>
      <div className="container">
        <div className="demo-intro">
          <div className="hero-copy">
            <h1 className="hero-title">{t("Tu agente personal, a un mensaje de distancia.", "Your personal agent, one text away.")}</h1>
            <p className="hero-lead">{simple
              ? t("Dile qué quieres, revisa lo que va a hacer y dale permiso una vez. Así de simple.",
                "Tell it what you want, check what it will do and give your OK once. That’s it.")
              : t("Pide una tarea, revisa el plan y aprueba una sola vez. El recibo te muestra qué se ejecutó.",
                "Request a task, review the plan and approve once. Your receipt shows what ran.")}</p>
            <p className="demo-hint">{t("Puedes probar la web sin instalar la app.", "Try it in your browser. No app required.")}</p>
            <LiveNotice english={english} simple={simple} chatState={chatState} examplesReady={luxor !== "offline"} />
            {simple && routeNav}
          </div>
          <div className="demo-choices">
            {simple ? picker : <>{routeNav}{picker}</>}
          </div>
        </div>
        <div ref={panel} className="demo-panel" tabIndex={-1}>
          <div className="demo-tools">
            {active && <a href="#sandbox-vivo"><ArrowUp size={15} />{t("Volver a las opciones", "Back to options")}</a>}
            {!template && shown !== "sandbox-luxor" && luxor === "ready" &&
              <a href="#sandbox-luxor"><Terminal size={16} />{simple ? t("Probar un ejemplo en vivo", "Try a live example") : t("Probar Luxor en vivo", "Try Luxor live")}</a>}
            {!template && shown !== "sandbox-recording" && <a href="#sandbox-recording"><PlayCircle size={16} />{simple ? t("Ver cómo funciona", "See how it works") : t("Ver grabación", "Watch replay")}</a>}
          </div>
          {template && <TemplatePanel key={`${template.id}-${english}`} english={english} simple={simple} template={template} chatState={chatState}
            luxorReady={luxor === "ready"} onAskAgent={onAskAgent} />}
          <div hidden={shown !== "sandbox-luxor"}>
            <LuxorPrimes english={english} simple={simple} availability={luxor} onAvailability={setLuxor} />
          </div>
          <div hidden={shown !== "sandbox-chat"} id="sandbox-chat">{children}</div>
          <div hidden={shown !== "sandbox-recording"}><RecordedSandboxRun english={english} simple={simple} /></div>
          <div hidden={shown !== "imessage"} id="imessage"><MessagesGuide english={english} /></div>
        </div>
      </div>
    </section>
  );
}
