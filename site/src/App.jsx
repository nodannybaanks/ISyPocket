import { Component, lazy, Suspense, useEffect, useMemo, useState } from "react";
import {
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  Lock,
  Moon,
  RotateCcw,
  Server,
  ShieldCheck,
  Sun,
  Terminal,
  Wrench,
} from "lucide-react";
import LiveSandboxChat from "./components/LiveSandboxChat";
import { loadStoredMode, readViewMode, saveMode, TECHNICAL_SECTIONS } from "./lib/viewMode";
import {
  API_ENDPOINTS,
  CATALOG_ACTIONS,
  IOS_SCREENS,
  LLM_PROVIDERS,
  MCP_SERVERS,
  PIPELINE_STAGES,
  SIMULATION_SCENARIOS,
} from "./data/pocketData";

const PocketScene3D = lazy(() => import("./components/PocketScene3D"));

// Keep the demo usable when WebGL is disabled or the optional 3D bundle fails.
class SceneBoundary extends Component {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }

  render() {
    if (this.state.failed) return (
      <figure className="scene-preview">
        <img src="/screenshots/approvals-dark.png" alt="Vista previa de una aprobación en ISyPocket" />
        <figcaption>Vista previa de la app. La escena 3D no está disponible en este navegador.</figcaption>
      </figure>
    );
    return <Suspense fallback={<p>Cargando simulador…</p>}>{this.props.children}</Suspense>;
  }
}

function CopyButton({ text, label = "Copiar" }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard fallback ignored if blocked
    }
  };

  return (
    <button type="button" className="copy-btn" onClick={handleCopy}>
      {copied ? <Check size={14} /> : <Copy size={14} />}
      <span>{copied ? "Copiado" : label}</span>
    </button>
  );
}

export default function App() {
  const [english, setEnglish] = useState(() => {
    const query = new URLSearchParams(window.location.search).get("lang");
    if (query === "en" || query === "es") return query === "en";
    // No explicit choice: follow the visitor's browser. Spanish stays Spanish, everyone else gets English.
    const preferred = navigator.languages?.[0] ?? navigator.language ?? "en";
    return !/^es\b/i.test(preferred);
  });
  const [mode, setMode] = useState(() => readViewMode({
    search: window.location.search,
    hash: window.location.hash,
    stored: loadStoredMode(),
  }));
  const simple = mode === "simple";
  const changeMode = (next) => {
    setMode(next);
    saveMode(next);
    const url = new URL(window.location.href);
    url.searchParams.delete("modo");
    url.searchParams.delete("mode");
    window.history.replaceState(null, "", url);
  };

  // A link to a technical section (for example #api) switches to technical mode.
  useEffect(() => {
    const onHash = () => {
      const id = window.location.hash.slice(1);
      if (!TECHNICAL_SECTIONS.includes(id)) return;
      setMode("technical");
      requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView());
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const embedded = useMemo(() => {
    try { return window.self !== window.top; } catch { return true; }
  }, []);

  useEffect(() => {
    document.documentElement.lang = english ? "en" : "es";
  }, [english]);

  const switchLanguage = () => {
    const url = new URL(window.location.href);
    url.searchParams.set("lang", english ? "es" : "en");
    if (!document.getElementById(url.hash.slice(1))?.closest(".demo-start")) url.hash = "";
    window.history.replaceState(null, "", url);
    setEnglish(!english);
  };

  const [theme, setTheme] = useState("dark");
  const [scenarioId, setScenarioId] = useState("write-note");
  const [stageIndex, setStageIndex] = useState(3);
  const [pulseNonce, setPulseNonce] = useState(0);
  const [isReplaying, setIsReplaying] = useState(false);
  const [providerId, setProviderId] = useState("adaption");
  const [screenId, setScreenId] = useState("home");
  const [catalogFilter, setCatalogFilter] = useState("all");
  const [catalogQuery, setCatalogQuery] = useState("");
  const [mcpName, setMcpName] = useState("pocket-web");
  const [apiId, setApiId] = useState("v1-chat");

  const scenario = useMemo(
    () => SIMULATION_SCENARIOS.find((s) => s.id === scenarioId) || SIMULATION_SCENARIOS[0],
    [scenarioId]
  );

  const provider = useMemo(
    () => LLM_PROVIDERS.find((p) => p.id === providerId) || LLM_PROVIDERS[0],
    [providerId]
  );

  const activeStage = PIPELINE_STAGES[stageIndex] || PIPELINE_STAGES[0];
  const activeStepData = scenario.steps[Math.min(stageIndex, scenario.steps.length - 1)];
  const activeScreen = IOS_SCREENS.find((s) => s.id === screenId) || IOS_SCREENS[0];
  const activeMcp = MCP_SERVERS.find((m) => m.name === mcpName) || MCP_SERVERS[0];
  const activeEndpoint = API_ENDPOINTS.find((e) => e.id === apiId) || API_ENDPOINTS[0];

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute("content", theme === "dark" ? "#121413" : "#F7F3EA");
    }
  }, [theme]);

  const filteredCatalog = useMemo(() => {
    const q = catalogQuery.trim().toLowerCase();
    return CATALOG_ACTIONS.filter((item) => {
      if (catalogFilter === "read" && !item.readOnly) return false;
      if (catalogFilter === "write" && item.readOnly) return false;
      if (!q) return true;
      return (
        item.kind.toLowerCase().includes(q) ||
        item.title.toLowerCase().includes(q) ||
        item.group.toLowerCase().includes(q)
      );
    });
  }, [catalogFilter, catalogQuery]);

  const triggerScenario = (nextId) => {
    setScenarioId(nextId);
    setStageIndex(0);
    setPulseNonce((n) => n + 1);
  };

  // Step through the 4 stages smoothly when user selects or replays a scenario
  useEffect(() => {
    if (pulseNonce === 0) return undefined;
    setIsReplaying(true);
    const t1 = setTimeout(() => setStageIndex(1), 520);
    const t2 = setTimeout(() => setStageIndex(2), 1120);
    const t3 = setTimeout(() => {
      setStageIndex(3);
      setIsReplaying(false);
    }, 1780);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
      clearTimeout(t3);
    };
  }, [pulseNonce]);

  return (
    <div className="page-shell">
      <header className="topbar">
        <div className="topbar-inner">
          <a href="#inicio" className="brand-mark">
            <span className="brand-icon" aria-hidden="true">
              <ShieldCheck size={17} />
            </span>
            <span>ISyPocket</span>
          </a>

          <nav className="nav-links" aria-label={english ? "Main navigation" : "Navegación principal"}>
            <a href="#sandbox-vivo">{english ? "Try the demo" : "Probar la demo"}</a>
            {simple ? <a href="#como-funciona">{english ? "How it works" : "Cómo funciona"}</a>
              : <a href="#flujo">{english ? "How it works" : "Flujo verificado"}</a>}
            {!english && !simple && <>
              <a href="#catalogo">Catálogo e iOS</a>
              <a href="#proveedores">Proveedores LLM</a>
              <a href="#hub">PocketMCP Hub</a>
              <a href="#api">API y arranque</a>
            </>}
          </nav>

          <div className="topbar-actions">
            <button type="button" className="theme-toggle mode-toggle" aria-pressed={!simple}
              aria-label={english ? "Technical mode" : "Modo técnico"}
              onClick={() => changeMode(simple ? "technical" : "simple")}
              title={simple ? (english ? "Show terminal output, receipts and how it is built" : "Mostrar terminal, recibos y cómo está hecho")
                : (english ? "Hide the technical detail" : "Ocultar lo técnico")}>
              <Wrench size={15} aria-hidden="true" />
              <span>{english ? "Technical mode" : "Modo técnico"}</span>
            </button>
            <button type="button" className="theme-toggle" onClick={switchLanguage}
              lang={english ? "es" : "en"}>{english ? "Español" : "English"}</button>
            <button
              type="button"
              className="theme-toggle"
              onClick={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
              aria-label={english ? "Switch color theme" : "Cambiar entre tema Carbón y Marfil"}
            >
              {theme === "dark" ? <Sun size={15} /> : <Moon size={15} />}
              <span>{theme === "dark" ? (english ? "Light" : "Marfil") : (english ? "Dark" : "Carbón")}</span>
            </button>
          </div>
        </div>
      </header>

      {embedded && (
        <p className="embed-note">
          {english ? "Some previews limit this demo. " : "Algunas vistas previas limitan esta demo. "}
          <a href={window.location.href} target="_blank" rel="noopener">
            {english ? "Open ISyPocket in a new tab" : "Abrir ISyPocket en una pestaña nueva"}
          </a>
        </p>
      )}

      <main id="inicio">
        <LiveSandboxChat english={english} simple={simple} />
        {simple && <SimpleFlow english={english} onTechnical={() => changeMode("technical")} />}
        {!english && !simple && (
        <section className="hero-section">
          <div className="container">
            <div className="hero-grid">
              <div className="hero-copy">
                <h2>Simulador 3D de iMessage</h2>
                <p className="hero-lead">Explora los pasos de una tarea de ejemplo. La animación no envía mensajes ni ejecuta acciones.</p>

                <div className="sim-panel">
                  <div className="sim-panel-head">
                    <span className="sim-panel-title">Elige un escenario</span>
                    <span className="sim-hint">Corre al elegir · Arrastra el 3D</span>
                  </div>

                  <div className="scenario-buttons" role="group" aria-label="Escenarios de prueba">
                    {SIMULATION_SCENARIOS.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => triggerScenario(item.id)}
                        className={`scenario-btn ${scenarioId === item.id ? "active" : ""} tone-${item.category}`}
                      >
                        <span className="scenario-dot" style={{ background: item.colorHex }} />
                        <span>{item.shortLabel}</span>
                      </button>
                    ))}
                  </div>

                  <div className="imessage-preview">
                    <div className="bubble-row outbound">
                      <span className="bubble-meta">Tú en iMessage</span>
                      <div className="bubble user">{scenario.prompt}</div>
                    </div>
                    <div className="bubble-row inbound">
                      <span className="bubble-meta">
                        ISyPocket ({provider.name}) · Etapa 0{stageIndex + 1}/04
                      </span>
                      <div className={`bubble reply ${scenario.outcome === "denied" ? "denied" : ""}`}>
                        {stageIndex < 3 ? activeStepData.summary : scenario.replyText}
                      </div>
                    </div>
                  </div>

                  <div className="sim-footer">
                    <button
                      type="button"
                      className="fire-btn"
                      onClick={() => triggerScenario(scenarioId)}
                      aria-label="Repetir animación del flujo en la escena 3D"
                    >
                      <RotateCcw size={15} />
                      <span>{isReplaying ? `Reproduciendo 0${stageIndex + 1}/04…` : "Repetir"}</span>
                    </button>
                    <span className="mono" style={{ fontSize: "0.8rem", color: "var(--ink-muted)" }}>
                      {scenario.outcome === "denied"
                        ? "status: denied"
                        : `recibo: ${scenario.receiptCode}`}
                    </span>
                  </div>
                </div>

                <div className="hero-facts">
                  <div className="fact-item">
                    <span className="fact-value">27</span>
                    <span className="fact-label">Acciones en catálogo cerrado</span>
                  </div>
                  <div className="fact-item">
                    <span className="fact-value">9</span>
                    <span className="fact-label">Servidores PocketMCP Hub</span>
                  </div>
                  <div className="fact-item">
                    <span className="fact-value">43 / 43</span>
                    <span className="fact-label">Pruebas de contrato en verde</span>
                  </div>
                </div>
              </div>

              <div className="stage-frame">
                <SceneBoundary>
                <PocketScene3D
                  scenario={scenario}
                  provider={provider}
                  stageIndex={stageIndex}
                  pulseNonce={pulseNonce}
                  theme={theme}
                />

                <div className="stage-hud-top">
                  <div className="hud-chip">
                    <Cpu size={14} style={{ color: provider.accentHex }} />
                    <span>
                      Prisma: <strong>{provider.name}</strong>
                    </span>
                  </div>
                  <div className="hud-chip">
                    <Lock size={14} style={{ color: "var(--jade)" }} />
                    <span>
                      Anillo: <strong>27 muescas · 9 nodos MCP</strong>
                    </span>
                  </div>
                </div>

                <div className="stage-hud-bottom">
                  <div className="stage-stepper" role="group" aria-label="Etapas del pipeline">
                    {PIPELINE_STAGES.map((st, idx) => (
                      <button
                        key={st.id}
                        type="button"
                        className={`stage-pill-btn ${stageIndex === idx ? "active" : ""}`}
                        onClick={() => setStageIndex(idx)}
                      >
                        {st.number} {st.id}
                      </button>
                    ))}
                  </div>
                  <span className="mono" style={{ fontSize: "0.75rem", color: "var(--ink-muted)" }}>
                    WebGL · Three.js
                  </span>
                </div>
                </SceneBoundary>
              </div>
            </div>
          </div>
        </section>

        )}

        {simple ? null : english ? <EnglishFlow /> : <>
        <section id="flujo" className="doc-section">
          <div className="container">
            <div className="section-header">
              <h2>Cuatro compuertas entre tu mensaje y el dispositivo</h2>
              <p>
                Ningún modelo tiene acceso libre al shell ni al teléfono. Cada mensaje atraviesa
                cuatro etapas verificables antes de producir un recibo.
              </p>
            </div>

            <div className="pipeline-layout">
              <div className="pipeline-rail">
                {PIPELINE_STAGES.map((stage, idx) => (
                  <button
                    key={stage.id}
                    type="button"
                    className={`pipeline-step ${stageIndex === idx ? "active" : ""}`}
                    onClick={() => setStageIndex(idx)}
                  >
                    <span className="step-num">{stage.number}</span>
                    <div>
                      <div className="step-title-row">
                        <span className="step-title">{stage.title}</span>
                        <span className="step-sub">{stage.subtitle}</span>
                      </div>
                      <p className="step-desc">{stage.description}</p>
                    </div>
                  </button>
                ))}
              </div>

              <aside className="pipeline-inspector">
                <div className="inspector-file mono">
                  <Terminal size={14} />
                  <span>{activeStage.file}</span>
                </div>

                <div>
                  <h3 style={{ fontSize: "1.35rem", marginBottom: "8px" }}>
                    {activeStepData.title}
                  </h3>
                  <p style={{ margin: 0, color: "var(--ink-secondary)", fontSize: "0.94rem" }}>
                    {activeStepData.summary}
                  </p>
                </div>

                <ul className="invariant-list">
                  {activeStage.invariants.map((inv) => (
                    <li key={inv}>
                      <CheckCircle2 size={16} />
                      <span>{inv}</span>
                    </li>
                  ))}
                </ul>

                <div>
                  <div className="code-header">
                    <span className="mono">Payload en vivo · escenario "{scenario.shortLabel}"</span>
                    <CopyButton text={JSON.stringify(activeStepData.payload, null, 2)} />
                  </div>
                  <pre className="code-block">
                    <code>{JSON.stringify(activeStepData.payload, null, 2)}</code>
                  </pre>
                </div>
              </aside>
            </div>
          </div>
        </section>

        {/* SECTION 2: NATIVE IOS APP & 27-ACTION CATALOG */}
        <section id="catalogo" className="doc-section">
          <div className="container">
            <div className="section-header">
              <h2>Interfaz SwiftUI nativa y catálogo cerrado de 27 acciones</h2>
              <p>
                Las pantallas reales de ISyPocket comparten los mismos tokens de color Marfil,
                Carbón y Jade definidos en PocketTheme.swift y compilados a IPA arm64 con xtool.
              </p>
            </div>

            <div className="ios-catalog-grid">
              <div className="ios-showcase">
                <div className="ios-tabs" role="tablist" aria-label="Pantallas de la app iOS">
                  {IOS_SCREENS.map((scr) => (
                    <button
                      key={scr.id}
                      type="button"
                      role="tab"
                      aria-selected={screenId === scr.id}
                      className={`ios-tab ${screenId === scr.id ? "active" : ""}`}
                      onClick={() => setScreenId(scr.id)}
                    >
                      {scr.label}
                    </button>
                  ))}
                </div>

                <div className="phone-bezel-frame">
                  <img
                    src={theme === "dark" ? activeScreen.darkSrc : activeScreen.lightSrc}
                    alt={`Pantalla ${activeScreen.label} de ISyPocket en modo ${theme === "dark" ? "Carbón" : "Marfil"}`}
                    loading="eager"
                  />
                </div>

                <p className="ios-caption">{activeScreen.caption}</p>
              </div>

              <div className="catalog-panel">
                <div className="catalog-toolbar">
                  <div className="filter-pills">
                    <button
                      type="button"
                      className={`filter-pill ${catalogFilter === "all" ? "active" : ""}`}
                      onClick={() => setCatalogFilter("all")}
                    >
                      Todas ({CATALOG_ACTIONS.length})
                    </button>
                    <button
                      type="button"
                      className={`filter-pill ${catalogFilter === "read" ? "active" : ""}`}
                      onClick={() => setCatalogFilter("read")}
                    >
                      Solo lectura ({CATALOG_ACTIONS.filter((a) => a.readOnly).length})
                    </button>
                    <button
                      type="button"
                      className={`filter-pill ${catalogFilter === "write" ? "active" : ""}`}
                      onClick={() => setCatalogFilter("write")}
                    >
                      Requiere aprobación ({CATALOG_ACTIONS.filter((a) => !a.readOnly).length})
                    </button>
                  </div>

                  <input
                    type="search"
                    className="catalog-search"
                    placeholder="Filtrar acción o grupo..."
                    value={catalogQuery}
                    onChange={(e) => setCatalogQuery(e.target.value)}
                    aria-label="Filtrar catálogo de acciones"
                  />
                </div>

                <div className="catalog-table">
                  <div className="catalog-row header">
                    <span>Identificador</span>
                    <span>Acción autorizada</span>
                    <span>Límite</span>
                    <span>Política</span>
                  </div>
                  {filteredCatalog.map((item) => (
                    <div key={item.kind} className="catalog-row">
                      <span className="action-kind mono">{item.kind}</span>
                      <span>
                        {item.title}{" "}
                        <span style={{ color: "var(--ink-muted)", fontSize: "0.8rem" }}>
                          ({item.group})
                        </span>
                      </span>
                      <span className="mono" style={{ color: "var(--ink-secondary)", fontSize: "0.82rem" }}>
                        {item.maxDetail} chars
                      </span>
                      <span className={`policy-badge ${item.readOnly ? "read" : "write"}`}>
                        {item.readOnly ? "Solo lectura" : "Aprobación 1×"}
                      </span>
                    </div>
                  ))}
                  {filteredCatalog.length === 0 && (
                    <div className="catalog-row">
                      <span style={{ color: "var(--ink-muted)" }}>
                        Ninguna acción coincide con "{catalogQuery}". Lo que no está en esta lista
                        se rechaza automáticamente.
                      </span>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* SECTION 3: MULTI-LLM SWITCHBOARD */}
        <section id="proveedores" className="doc-section">
          <div className="container">
            <div className="section-header">
              <h2>Escalera Multi-LLM con soporte nativo para reasoning</h2>
              <p>
                Selecciona un proveedor para sincronizar el prisma 3D del encabezado y copiar su
                configuración exacta para pocket-server/.linq.env.
              </p>
            </div>

            <div className="provider-layout">
              <div className="provider-list">
                {LLM_PROVIDERS.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className={`provider-tab ${providerId === item.id ? "active" : ""}`}
                    onClick={() => setProviderId(item.id)}
                  >
                    <div className="provider-tab-top">
                      <span className="provider-name">{item.name}</span>
                      <span className={`status-chip ${item.statusTone}`}>{item.status}</span>
                    </div>
                    <span className="provider-model mono">{item.model}</span>
                    <span style={{ fontSize: "0.8rem", color: "var(--ink-muted)" }}>
                      {item.tier}
                    </span>
                  </button>
                ))}
              </div>

              <div className="provider-detail">
                <div className="provider-detail-head">
                  <span className={`status-chip ${provider.statusTone}`} style={{ width: "fit-content" }}>
                    {provider.tier}
                  </span>
                  <h3>
                    {provider.name} ({provider.model})
                  </h3>
                  <span className="provider-url mono">{provider.baseUrl}</span>
                </div>

                <ul className="invariant-list">
                  {provider.highlights.map((h) => (
                    <li key={h}>
                      <CheckCircle2 size={16} />
                      <span>{h}</span>
                    </li>
                  ))}
                </ul>

                <div>
                  <div className="code-header">
                    <span className="mono">pocket-server/.linq.env (chmod 600 · gitignored)</span>
                    <CopyButton text={provider.envSnippet} />
                  </div>
                  <pre className="code-block">
                    <code>{provider.envSnippet}</code>
                  </pre>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* SECTION 4: POCKETMCP HUB */}
        <section id="hub" className="doc-section">
          <div className="container">
            <div className="section-header">
              <h2>PocketMCP Hub: 9 servidores integrados sin dependencias</h2>
              <p>
                Descubrimiento progresivo (hub_discover, hub_describe, hub_execute) con guardia
                SSRF, sandbox aislado y registro de recibo por cada herramienta ejecutada.
              </p>
            </div>

            <div className="mcp-workbench">
              <div className="mcp-sidebar" role="tablist" aria-label="Servidores MCP integrados">
                {MCP_SERVERS.map((srv) => (
                  <button
                    key={srv.name}
                    type="button"
                    role="tab"
                    aria-selected={mcpName === srv.name}
                    className={`mcp-item ${mcpName === srv.name ? "active" : ""}`}
                    onClick={() => setMcpName(srv.name)}
                  >
                    <span className="mcp-item-name mono">{srv.name}</span>
                    <span className="mcp-item-count">{srv.tools.length} tools</span>
                  </button>
                ))}
              </div>

              <div className="mcp-detail">
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px", flexWrap: "wrap" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                    <Server size={20} style={{ color: "var(--jade)" }} />
                    <h3 className="mono" style={{ fontSize: "1.35rem" }}>
                      {activeMcp.name}
                    </h3>
                  </div>
                  <span className="status-chip jade">{activeMcp.policy}</span>
                </div>

                <p style={{ margin: 0, color: "var(--ink)", fontWeight: 500 }}>
                  {activeMcp.role}
                </p>
                <p style={{ margin: 0, color: "var(--ink-secondary)", maxWidth: "64ch" }}>
                  {activeMcp.description}
                </p>

                <div>
                  <div style={{ fontSize: "0.84rem", color: "var(--ink-muted)", marginBottom: "10px" }}>
                    Herramientas expuestas
                  </div>
                  <div className="mcp-tool-chips">
                    {activeMcp.tools.map((tool) => (
                      <span key={tool} className="tool-chip mono">
                        {tool}
                      </span>
                    ))}
                  </div>
                </div>

                <div>
                  <div className="code-header">
                    <span className="mono">Llamada del agente autónomo (hub_execute)</span>
                    <CopyButton text={activeMcp.example} />
                  </div>
                  <pre className="code-block">
                    <code>{activeMcp.example}</code>
                  </pre>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* SECTION 5: API REFERENCE & QUICKSTART */}
        <section id="api" className="doc-section">
          <div className="container">
            <div className="section-header">
              <h2>API Sandbox OpenAI y referencia local en :8795</h2>
              <p>
                Escucha en 127.0.0.1:8795 y expone rutas compatibles con OpenAI, Standard Webhooks
                de Linq y esquema OpenAPI 3.1.0 detrás de túnel HTTPS.
              </p>
            </div>

            <div className="api-tabs" role="tablist" aria-label="Endpoints del servidor">
              {API_ENDPOINTS.map((ep) => (
                <button
                  key={ep.id}
                  type="button"
                  role="tab"
                  aria-selected={apiId === ep.id}
                  className={`api-tab ${apiId === ep.id ? "active" : ""}`}
                  onClick={() => setApiId(ep.id)}
                >
                  <span className={`method-tag ${ep.method}`}>{ep.method}</span>
                  <span className="mono">{ep.path}</span>
                </button>
              ))}
            </div>

            <div className="api-console">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", flexWrap: "wrap", gap: "12px" }}>
                <div>
                  <h3 style={{ fontSize: "1.3rem", marginBottom: "6px" }}>
                    {activeEndpoint.title}
                  </h3>
                  <p style={{ margin: 0, color: "var(--ink-secondary)", maxWidth: "68ch" }}>
                    {activeEndpoint.description}
                  </p>
                </div>
                <span className="status-chip slate mono">{activeEndpoint.auth}</span>
              </div>

              <div className="api-console-grid">
                <div>
                  <div className="code-header">
                    <span className="mono">Solicitud cURL</span>
                    <CopyButton text={activeEndpoint.curl} />
                  </div>
                  <pre className="code-block">
                    <code>{activeEndpoint.curl}</code>
                  </pre>
                </div>

                <div>
                  <div className="code-header">
                    <span className="mono">Respuesta JSON</span>
                    <CopyButton text={activeEndpoint.response} />
                  </div>
                  <pre className="code-block">
                    <code>{activeEndpoint.response}</code>
                  </pre>
                </div>
              </div>
            </div>

            <div className="quickstart-strip">
              <div className="quickstart-box">
                <h4>1. Verificar contrato (67 pruebas)</h4>
                <p>Valida HMAC, deduplicación, aprobaciones, razonamiento y PocketMCP Hub.</p>
                <pre className="code-block">
                  <code>cd pocket-server && npm test</code>
                </pre>
              </div>
              <div className="quickstart-box">
                <h4>2. Correr demo end-to-end</h4>
                <p>Simula iMessage entrante, reintento ignorado, aprobación única y recibo.</p>
                <pre className="code-block">
                  <code>cd pocket-server && npm run demo</code>
                </pre>
              </div>
              <div className="quickstart-box">
                <h4>3. Empaquetar IPA desde Linux</h4>
                <p>Compila la app SwiftUI arm64 sin firmar con xtool (sin instalar automáticamente).</p>
                <pre className="code-block">
                  <code>cd pocket-app && xtool dev build -c release --ipa</code>
                </pre>
              </div>
            </div>
          </div>
        </section>
        </>}
      </main>

      <footer className="site-footer">
        <div className="container footer-inner">
          <span>{english ? "ISyPocket · Built on iSyCode Móvil · MIT License" : "ISyPocket · Derivada de iSyCode Móvil · Licencia MIT"}</span>
          <span className="mono">{english ? "Charcoal · Ivory · Jade" : "Carbón · Marfil · Jade"}</span>
        </div>
      </footer>
    </div>
  );
}

// Simple mode: how it works in everyday words, and one way into the technical detail.
function SimpleFlow({ english, onTechnical }) {
  const steps = english ? [
    ["Ask", "Tell it what you want, or pick a template."],
    ["Check and say yes", "It shows you exactly what it will do. Nothing happens until you give your OK, and that OK only counts once."],
    ["Get the result", "You see what it made, and it keeps a receipt in case you want to check it later."],
  ] : [
    ["Pide", "Dile lo que quieres o elige una plantilla."],
    ["Revisa y da permiso", "Te muestra exactamente lo que va a hacer. No pasa nada hasta que le das permiso, y ese permiso solo vale una vez."],
    ["Recibe el resultado", "Ves lo que hizo y guarda un comprobante por si después quieres revisarlo."],
  ];
  return (
    <section id="como-funciona" className="doc-section simple-flow">
      <div className="container">
        <h2>{english ? "How it works" : "Cómo funciona"}</h2>
        <ol>
          {steps.map(([title, detail]) => <li key={title}><strong>{title}</strong><p>{detail}</p></li>)}
        </ol>
        <p className="simple-flow-more">
          {english ? "Curious about what’s inside, like the sandbox, the receipts and the API? "
            : "¿Te interesa lo de adentro, como el espacio aislado, los recibos y la API? "}
          <button type="button" className="copy-btn" onClick={onTechnical}>
            <Wrench size={14} aria-hidden="true" />{english ? "Switch to technical mode" : "Ver el modo técnico"}
          </button>
        </p>
      </div>
    </section>
  );
}

function EnglishFlow() {
  const stages = [
    ["Receive", "ISyPocket verifies the signed Linq webhook for the incoming iMessage."],
    ["Plan", "A model selects an action from the configured catalog, with the details the user can review."],
    ["Approve", "The user reviews the action on their iPhone and can issue a one-time approval or reject it."],
    ["Verify", "The action returns a receipt. The sandbox demo includes the execution result and a SHA-256 digest."],
  ];
  return (
    <section id="flujo" className="doc-section">
      <div className="container english-overview">
        <h2>From message to receipt</h2>
        <ol className="english-flow">
          {stages.map(([title, detail]) => <li key={title}><strong>{title}</strong><p>{detail}</p></li>)}
        </ol>
        <p>The live chat uses Bubblewrap. The fixed Python example runs separately on Luxor. You only need the paired iPhone app for the iMessage approval flow.</p>
      </div>
    </section>
  );
}
