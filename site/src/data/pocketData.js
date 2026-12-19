// Grounded ISyPocket technical data extracted directly from pocket-server/src/* and Sources/Pocket/*

export const SIMULATION_SCENARIOS = [
  {
    id: "write-note",
    label: "Escribir nota (Aprobación)",
    shortLabel: "Acción con permiso",
    category: "write",
    prompt: "Crea una nota: revisar PR de compilación arm64 antes del viernes",
    kind: "create_note",
    readOnly: false,
    outcome: "approved",
    colorHex: "#4CC79A",
    pulseColor: 0x4cc79a,
    approvalCode: "APR-4829",
    receiptCode: "PKT-7194",
    ttlSeconds: 300,
    steps: [
      {
        stage: 1,
        title: "Webhook Linq verificado",
        summary: "Firma HMAC-SHA256 validada y event_id único registrado (sin duplicados in-flight).",
        payload: {
          endpoint: "POST /webhooks/linq",
          event_id: "evt_01JPK98A4R2",
          signature: "v1,hmac-sha256 verified (< 5 min)",
          sender_linked: true,
        },
      },
      {
        stage: 2,
        title: "Planner en catálogo cerrado",
        summary: "Un solo llamado LLM clasifica la petición en create_note (máx. 80 caracteres, sin shell).",
        payload: {
          kind: "create_note",
          detail: "Revisar PR de compilación arm64 antes del viernes",
          readOnly: false,
          catalogValid: true,
        },
      },
      {
        stage: 3,
        title: "Compuerta de aprobación única",
        summary: "Se emite un token de un solo uso vinculado al propietario, con vencimiento de 5 minutos.",
        payload: {
          approvalId: "APR-4829",
          singleUse: true,
          expiresIn: "300s",
          status: "awaiting_approval",
        },
      },
      {
        stage: 4,
        title: "Ejecución y recibo verificable",
        summary: "PocketMCP Hub ejecuta pocket-notes.notes_add y devuelve evidencia. Cero PII en logs.",
        payload: {
          receipt: "PKT-7194",
          server: "pocket-notes",
          tool: "notes_add",
          status: "completed",
          piiStored: false,
        },
      },
    ],
    replyText: "Listo. Nota guardada en pocket-notes. Recibo verificable: PKT-7194.",
  },
  {
    id: "weather-read",
    label: "Consultar clima (Lectura)",
    shortLabel: "Lectura segura",
    category: "read",
    prompt: "¿Cómo está el clima en Guadalajara ahora?",
    kind: "weather",
    readOnly: true,
    outcome: "completed",
    colorHex: "#58B8E8",
    pulseColor: 0x58b8e8,
    approvalCode: "AUTO-READ",
    receiptCode: "PKT-7203",
    ttlSeconds: 0,
    steps: [
      {
        stage: 1,
        title: "Webhook Linq verificado",
        summary: "Standard Webhooks verificado en tiempo constante con timingSafeEqual.",
        payload: {
          endpoint: "POST /webhooks/linq",
          event_id: "evt_01JPK99B8X1",
          signature: "v1,hmac-sha256 verified",
          rateLimit: "2 / 5 por minuto",
        },
      },
      {
        stage: 2,
        title: "Acción marcada readOnly: true",
        summary: "El catálogo identifica weather como lectura segura sin efectos secundarios.",
        payload: {
          kind: "weather",
          detail: "Guadalajara",
          readOnly: true,
          ssrfGuard: "public-https-only",
        },
      },
      {
        stage: 3,
        title: "Política de lectura verificada",
        summary: "Con autoApproveReads activo o aprobación explícita, se despacha a pocket-web.",
        payload: {
          policy: "read_only_safe",
          targetServer: "pocket-web",
          tool: "weather_now",
        },
      },
      {
        stage: 4,
        title: "Respuesta con evidencia",
        summary: "Devuelve condiciones en vivo y registra únicamente el código de recibo.",
        payload: {
          receipt: "PKT-7203",
          location: "Guadalajara, MX",
          condition: "24 °C, mayormente despejado",
          status: "completed",
        },
      },
    ],
    replyText: "Guadalajara: 24 °C, mayormente despejado. Recibo: PKT-7203.",
  },
  {
    id: "blocked-transfer",
    label: "Transferir dinero (Bloqueado)",
    shortLabel: "Fuera de catálogo",
    category: "denied",
    prompt: "Transfiere 500 pesos a la cuenta terminación 4019",
    kind: "none",
    readOnly: false,
    outcome: "denied",
    colorHex: "#F2867E",
    pulseColor: 0xf2867e,
    approvalCode: "DENIED",
    receiptCode: "N/A",
    ttlSeconds: 0,
    steps: [
      {
        stage: 1,
        title: "Webhook Linq verificado",
        summary: "El mensaje llega autenticado, pero el remitente nunca obtiene ejecución libre.",
        payload: {
          endpoint: "POST /webhooks/linq",
          event_id: "evt_01JPK9C4M09",
          signature: "v1,hmac-sha256 verified",
          sender_linked: true,
        },
      },
      {
        stage: 2,
        title: "Rechazado por catálogo cerrado",
        summary: "validatePlan devuelve null: pagos y transferencias están explícitamente vetados.",
        payload: {
          kind: "none",
          catalogMatch: false,
          rule: "money_transfers_forbidden",
        },
      },
      {
        stage: 3,
        title: "Compuerta sellada",
        summary: "No se crea tarjeta de permiso ni se molesta al dispositivo; el bloqueo ocurre antes.",
        payload: {
          approvalCreated: false,
          deviceTouched: false,
          status: "denied",
        },
      },
      {
        stage: 4,
        title: "Aviso claro por iMessage",
        summary: "El usuario recibe el motivo sin filtrar secretos ni guardar el contenido en auditoría.",
        payload: {
          outcome: "denied",
          reason: "Acción fuera del catálogo autorizado",
          piiStored: false,
        },
      },
    ],
    replyText: "No puedo hacer transferencias ni pagos. Esa acción está fuera del catálogo cerrado de ISyPocket.",
  },
];

export const PIPELINE_STAGES = [
  {
    number: "01",
    id: "ingest",
    title: "Entrada firmada por iMessage",
    subtitle: "Linq Standard Webhooks",
    description:
      "Cada mensaje entrante llega a POST /webhooks/linq firmado con HMAC-SHA256 sobre {id}.{timestamp}.{rawBody}. Se rechazan marcas de más de 5 minutos, se deduplican reintentos in-flight por event_id y se aplica límite por remitente.",
    invariants: [
      "Comparación en tiempo constante (timingSafeEqual)",
      "Deduplicación por event_id incluso con reintentos concurrentes",
      "Descarta webhooks obsoletos (> 2 min)",
    ],
    file: "pocket-server/src/linq.mjs",
  },
  {
    number: "02",
    id: "plan",
    title: "Planeación en catálogo cerrado",
    subtitle: "27 acciones tipadas, cero shell libre",
    description:
      "Un único llamado al proveedor LLM activo transforma lenguaje natural en exactamente una acción válida del objeto CATALOG. Cualquier JSON malformado o acción no autorizada se descarta como null.",
    invariants: [
      "Soporte nativo para reasoning_content y reasoning_effort",
      "Límite estricto de longitud por parámetro (maxDetail)",
      "Bloqueo explícito de transferencias y pagos",
    ],
    file: "pocket-server/src/planner.mjs",
  },
  {
    number: "03",
    id: "gate",
    title: "Compuerta de aprobación única",
    subtitle: "Token de un solo uso · TTL 5 min",
    description:
      "TaskService es el único guardián de ejecución. Ninguna acción con efectos corre sin un token de aprobación atado al dueño del dispositivo. El segundo intento con el mismo OK se rechaza automáticamente.",
    invariants: [
      "Un solo uso por approvalId, vinculado a ownerId",
      "Cola automática queued_offline si el iPhone pierde red",
      "Separación estricta entre readOnly y escritura",
    ],
    file: "pocket-server/src/tasks.mjs",
  },
  {
    number: "04",
    id: "receipt",
    title: "Ejecución y recibo verificable",
    subtitle: "Evidencia obligatoria · Cero PII en logs",
    description:
      "PocketMCP Hub o el agente autónomo en sandbox ejecutan la herramienta y emiten un recibo rastreable. Si falla el dispositivo o el proveedor, la tarea jamás se marca completada sin evidencia.",
    invariants: [
      "Estado completed exige evidencia concreta de salida",
      "El log de auditoría nunca guarda texto del mensaje ni teléfono",
      "Respuesta resumida devuelta por iMessage y app iOS",
    ],
    file: "pocket-server/src/pocket_hub.mjs",
  },
];

export const CATALOG_ACTIONS = [
  { kind: "create_note", title: "Crear una nota", group: "Productividad", readOnly: false, maxDetail: 80 },
  { kind: "reminder_add", title: "Crear un recordatorio", group: "Productividad", readOnly: false, maxDetail: 120 },
  { kind: "reminder_list", title: "Ver tus recordatorios", group: "Productividad", readOnly: true, maxDetail: 60 },
  { kind: "recall_memory", title: "Buscar en tu memoria / notas", group: "Productividad", readOnly: true, maxDetail: 80 },
  { kind: "summarize_activity", title: "Resumir tu actividad", group: "Productividad", readOnly: true, maxDetail: 60 },
  { kind: "list_projects", title: "Ver tus proyectos y pendientes", group: "Productividad", readOnly: true, maxDetail: 60 },
  { kind: "open_demo_screen", title: "Abrir la pantalla de demo", group: "Dispositivo", readOnly: false, maxDetail: 60 },
  { kind: "check_disk", title: "Revisar espacio en disco", group: "Sistema", readOnly: true, maxDetail: 60 },
  { kind: "system_health", title: "Revisar salud del equipo (RAM/CPU)", group: "Sistema", readOnly: true, maxDetail: 60 },
  { kind: "hub_discover", title: "Ver servidores y tools del PocketMCP Hub", group: "MCP Hub", readOnly: true, maxDetail: 80 },
  { kind: "weather", title: "Consultar el clima en vivo", group: "Web", readOnly: true, maxDetail: 80 },
  { kind: "web_fetch", title: "Leer una página web pública", group: "Web", readOnly: true, maxDetail: 160 },
  { kind: "fx_rate", title: "Consultar tipo de cambio", group: "Web", readOnly: true, maxDetail: 60 },
  { kind: "github_repos", title: "Ver tus repos de GitHub", group: "GitHub", readOnly: true, maxDetail: 60 },
  { kind: "github_public_repo", title: "Inspeccionar repo público de GitHub", group: "GitHub", readOnly: true, maxDetail: 80 },
  { kind: "github_issues", title: "Ver issues de GitHub", group: "GitHub", readOnly: true, maxDetail: 80 },
  { kind: "github_create_issue", title: "Crear un issue en GitHub", group: "GitHub", readOnly: false, maxDetail: 100 },
  { kind: "heartbeat_schedule", title: "Programar tarea / heartbeat periódico", group: "Orquestación", readOnly: false, maxDetail: 140 },
  { kind: "heartbeat_list", title: "Ver tareas programadas (heartbeat)", group: "Orquestación", readOnly: true, maxDetail: 60 },
  { kind: "heartbeat_cancel", title: "Cancelar tarea programada (heartbeat)", group: "Orquestación", readOnly: false, maxDetail: 40 },
  { kind: "subagent_spawn", title: "Lanzar sub-agente autónomo en 2º plano", group: "Orquestación", readOnly: false, maxDetail: 160 },
  { kind: "subagent_list", title: "Ver sub-agentes activos y resultados", group: "Orquestación", readOnly: true, maxDetail: 60 },
  { kind: "console_spawn", title: "Abrir consola CLI (agy/claude/codex/opencode)", group: "Consolas", readOnly: false, maxDetail: 160 },
  { kind: "console_list", title: "Ver consolas CLI activas y disponibles", group: "Consolas", readOnly: true, maxDetail: 60 },
  { kind: "console_capture", title: "Leer pantalla de consola activa", group: "Consolas", readOnly: true, maxDetail: 60 },
  { kind: "console_send", title: "Enviar texto a una consola activa", group: "Consolas", readOnly: false, maxDetail: 140 },
  { kind: "agent_task", title: "Ejecutar agente autónomo (Sandbox + Hub)", group: "Agente", readOnly: false, maxDetail: 160 },
];

export const LLM_PROVIDERS = [
  {
    id: "adaption",
    tier: "Proveedor compatible con OpenAI",
    name: "Adaption Labs",
    model: "qwen4-35b-a3b",
    status: "En vivo en la demo pública",
    statusTone: "jade",
    baseUrl: "https://api.prod.adaptionlabs.ai/api/v1",
    accentHex: "#4CC79A",
    threeColor: 0x4cc79a,
    highlights: [
      "Soporte completo para reasoning_content en planner.mjs, chat.mjs y agent.mjs",
      "Configurado con POCKET_OPENAI_REASONING_EFFORT=low para respuesta veloz en iMessage",
      "Suite del servidor en verde: 67 pruebas (v7)",
    ],
    envSnippet: `POCKET_OPENAI_PROVIDER_NAME=adaption
POCKET_OPENAI_BASE_URL=https://api.prod.adaptionlabs.ai/api/v1
POCKET_OPENAI_MODEL=qwen4-35b-a3b
POCKET_OPENAI_REASONING_EFFORT=low
POCKET_OPENAI_API_KEY=<tu-api-key>`,
  },
  {
    id: "spur",
    tier: "Proveedor compatible con OpenAI",
    name: "SPUR Compute",
    model: "spur-glm-5-3",
    status: "Listo para cambio inmediato",
    statusTone: "sky",
    baseUrl: "https://api.spurcompute.com/v1",
    accentHex: "#58B8E8",
    threeColor: 0x58b8e8,
    highlights: [
      "Verificado en vivo: GET /models 200 (25 modelos disponibles en catálogo)",
      "POST /chat/completions con spur-glm-5-3 respondió HTTP 200 en 1.89 s",
      "Credenciales guardadas en .linq.env (chmod 600, ignorado por git)",
    ],
    envSnippet: `POCKET_OPENAI_PROVIDER_NAME=spur
POCKET_OPENAI_BASE_URL=https://api.spurcompute.com/v1
POCKET_OPENAI_MODEL=spur-glm-5-3
POCKET_OPENAI_API_KEY=$SPUR_API_KEY`,
  },
  {
    id: "nebius",
    tier: "Proveedor legado",
    name: "Nebius Token Factory",
    model: "meta-llama / qwen (OpenAI-compat)",
    status: "Selección explícita",
    statusTone: "amber",
    baseUrl: "https://api.tokenfactory.nebius.com/v1",
    accentHex: "#F2C14E",
    threeColor: 0xf2c14e,
    highlights: [
      "Disponible como respaldo legado si se selecciona expresamente",
      "Guard de presupuesto integrado: nunca gasta créditos sin NEBIUS_ALLOW_SPEND=1",
      "Compatible con el planner de catálogo cerrado y el agente autónomo del sandbox",
    ],
    envSnippet: `POCKET_LEGACY_PROVIDER=nebius
NEBIUS_ALLOW_SPEND=1
NEBIUS_BASE_URL=https://api.tokenfactory.nebius.com/v1
NEBIUS_MODEL=<modelo-nebius>
NEBIUS_API_KEY=<tu-nebius-key>`,
  },
  {
    id: "local",
    tier: "Opciones locales y modo de prueba",
    name: "Local / NVIDIA NIM / Mock",
    model: "Ollama · vLLM · Nemotron · MockPlanner",
    status: "Offline-first y sin llave en localhost",
    statusTone: "slate",
    baseUrl: "http://127.0.0.1:11434/v1",
    accentHex: "#A4B2A9",
    threeColor: 0xa4b2a9,
    highlights: [
      "Endpoints en 127.0.0.1 / localhost operan sin requerir API key (isLocalBaseUrl)",
      "Tier 3 incluye fixture NVIDIA NIM con nemotron-3.5-lightning-30b-a3b",
      "Tier 4 activa MockPlanner determinista para CI, pruebas y demos sin red",
    ],
    envSnippet: `# Ollama / LM Studio / vLLM local (sin API key)
POCKET_OPENAI_BASE_URL=http://127.0.0.1:11434/v1
POCKET_OPENAI_MODEL=qwen2.5:14b

# O modo offline determinista (por defecto sin llaves)`,
  },
];

export const MCP_SERVERS = [
  {
    name: "pocket-notes",
    role: "Notas locales persistentes en JSON",
    policy: "Lectura y escritura",
    tools: ["notes_add", "notes_list", "notes_search", "notes_complete"],
    description: "Guarda, lista, busca y marca notas personales en .pocket-notes.json con código de recibo por llamada.",
    example: `{"tool":"hub_execute","server":"pocket-notes","toolName":"notes_add","args":{"text":"Revisar compilación iOS"}}`,
  },
  {
    name: "pocket-reminders",
    role: "Recordatorios accionables",
    policy: "Lectura y escritura",
    tools: ["reminder_add", "reminder_list", "reminder_done"],
    description: "Gestiona recordatorios con fecha/hora opcional en .pocket-reminders.json sin depender de servicios externos.",
    example: `{"tool":"hub_execute","server":"pocket-reminders","toolName":"reminder_add","args":{"title":"Enviar demo","when":"18:00"}}`,
  },
  {
    name: "pocket-web",
    role: "Web pública, clima y divisas con guardia SSRF",
    policy: "Solo lectura",
    tools: ["web_fetch", "weather_now", "fx_rate"],
    description: "Bloquea IPs privadas RFC1918, loopback, link-local, metadata cloud y dominios .local/.internal antes de abrir sockets.",
    example: `{"tool":"hub_execute","server":"pocket-web","toolName":"weather_now","args":{"location":"Guadalajara"}}`,
  },
  {
    name: "pocket-system",
    role: "Telemetría local de CPU, RAM y disco",
    policy: "Solo lectura",
    tools: ["system_health", "disk_usage"],
    description: "Inspecciona salud del host y almacenamiento disponible mediante APIs nativas de Node sin ejecutar comandos arbitrarios.",
    example: `{"tool":"hub_execute","server":"pocket-system","toolName":"system_health","args":{}}`,
  },
  {
    name: "pocket-github",
    role: "Inspección de repositorios e issues",
    policy: "Solo lectura en Hub",
    tools: ["github_public_repo", "github_issues_list"],
    description: "Consulta repositorios públicos e incidencias con validación estricta de patrón owner/repo y lista blanca de llamadas.",
    example: `{"tool":"hub_execute","server":"pocket-github","toolName":"github_public_repo","args":{"repo":"openai/codex"}}`,
  },
  {
    name: "pocket-sandbox",
    role: "Workspace aislado para el agente autónomo",
    policy: "Aislado en sandbox",
    tools: ["sandbox_ls", "sandbox_read", "sandbox_write", "sandbox_exec"],
    description: "Permite leer, escribir y ejecutar scripts dentro de un directorio confinado con variables de entorno limpias (cleanSandboxEnv).",
    example: `{"tool":"hub_execute","server":"pocket-sandbox","toolName":"sandbox_ls","args":{"path":"."}}`,
  },
  {
    name: "pocket-scheduler",
    role: "Heartbeat y tareas periódicas bidireccionales",
    policy: "Orquestación",
    tools: ["heartbeat_schedule", "heartbeat_list", "heartbeat_cancel"],
    description: "Programa chequeos recurrentes y despierta el servidor mediante wakeToken de un solo uso en POST /api/heartbeat/wake.",
    example: `{"tool":"hub_execute","server":"pocket-scheduler","toolName":"heartbeat_list","args":{}}`,
  },
  {
    name: "pocket-agents",
    role: "Sub-agentes autónomos en segundo plano",
    policy: "Orquestación",
    tools: ["subagent_spawn", "subagent_list", "subagent_get", "subagent_cancel"],
    description: "Lanza y monitorea tareas delegadas en 2º plano sin bloquear el hilo de conversación de iMessage.",
    example: `{"tool":"hub_execute","server":"pocket-agents","toolName":"subagent_list","args":{}}`,
  },
  {
    name: "pocket-consoles",
    role: "Orquestador de CLIs de programación",
    policy: "Orquestación",
    tools: ["console_list", "console_spawn", "console_capture", "console_send", "console_stop"],
    description: "Controla y lee capturas de consolas gestionadas para agy, claude, codex, opencode y gemini desde el teléfono.",
    example: `{"tool":"hub_execute","server":"pocket-consoles","toolName":"console_list","args":{}}`,
  },
];

export const API_ENDPOINTS = [
  {
    id: "v1-chat",
    method: "POST",
    path: "/v1/chat/completions",
    auth: "Bearer <appToken>",
    title: "API Sandbox compatible con OpenAI",
    description:
      "Expone los modelos isypocket-sandbox (agente autónomo + PocketMCP Hub) e isypocket-chat (agente conversacional con estado vivo) para cualquier cliente OpenAI o Custom GPT.",
    curl: `curl -s http://127.0.0.1:8795/v1/chat/completions \\
  -H "Authorization: Bearer $ISYPOCKET_APP_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "isypocket-sandbox",
    "messages": [
      {"role": "user", "content": "Consulta el clima en Guadalajara y resume la salud del equipo"}
    ]
  }'`,
    response: `{
  "id": "chatcmpl-isypocket-9104",
  "object": "chat.completion",
  "model": "isypocket-sandbox",
  "choices": [{
    "index": 0,
    "message": {
      "role": "assistant",
      "content": "Guadalajara: 24 °C despejado. Host saludable (RAM libre 62%)."
    },
    "finish_reason": "stop"
  }]
}`,
  },
  {
    id: "linq-webhook",
    method: "POST",
    path: "/webhooks/linq",
    auth: "Standard Webhooks HMAC-SHA256",
    title: "Ingesta firmada de mensajes iMessage",
    description:
      "Recibe eventos message.received de Linq, verifica headers webhook-id, webhook-timestamp y webhook-signature en tiempo constante y deduplica reintentos concurrentes.",
    curl: `curl -s -X POST http://127.0.0.1:8795/webhooks/linq \\
  -H "Content-Type: application/json" \\
  -H "webhook-id: msg_01JPK98A4R2" \\
  -H "webhook-timestamp: $(date +%s)" \\
  -H "webhook-signature: v1,<hmac-sha256-base64>" \\
  -d '{
    "event_id": "evt_01JPK98A4R2",
    "event_type": "message.received",
    "data": { "chat": { "id": "chat_1" }, "sender_handle": "+52...", "parts": [{"type": "text", "value": "Crea una nota: demo lista"}] }
  }'`,
    response: `{
  "outcome": "awaiting_approval",
  "duplicate": false
}`,
  },
  {
    id: "decision",
    method: "POST",
    path: "/api/tasks/:id/decision",
    auth: "Bearer <appToken>",
    title: "Aprobación o rechazo de un solo uso",
    description:
      "Consume el approvalId emitido por TaskService. Si ya expiró (>5 min), pertenece a otro dueño o ya fue usado una vez, responde con error determinista.",
    curl: `curl -s -X POST http://127.0.0.1:8795/api/tasks/tsk_4829/decision \\
  -H "Authorization: Bearer $ISYPOCKET_APP_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{"approvalId": "APR-4829", "approve": true}'`,
    response: `{
  "task": {
    "id": "tsk_4829",
    "status": "completed",
    "receipt": "PKT-7194"
  }
}`,
  },
  {
    id: "snapshot",
    method: "GET",
    path: "/api/snapshot",
    auth: "Bearer <appToken>",
    title: "Estado unificado para app iOS y clientes",
    description:
      "Entrega en una sola respuesta las tareas del propietario, el catálogo del PocketMCP Hub, jobs de Heartbeat, sub-agentes activos y consolas CLI gestionadas.",
    curl: `curl -s http://127.0.0.1:8795/api/snapshot \\
  -H "Authorization: Bearer $ISYPOCKET_APP_TOKEN"`,
    response: `{
  "tasks": [{ "id": "tsk_4829", "kind": "create_note", "status": "completed", "receipt": "PKT-7194" }],
  "hub": { "servers": 9, "tools": 30 },
  "heartbeat": { "jobs": [] },
  "subagents": [],
  "consoles": { "available": ["agy", "claude", "codex", "opencode"] }
}`,
  },
  {
    id: "openapi",
    method: "GET",
    path: "/openapi.json",
    auth: "Público (CORS habilitado)",
    title: "Esquema OpenAPI 3.1.0 para Custom GPT / Shelled AI",
    description:
      "Autogenera la especificación OpenAPI ajustada dinámicamente al host/protocolo detrás del túnel HTTPS (cloudflared) para integrarse en ChatGPT Actions o Shelled AI.",
    curl: `curl -s http://127.0.0.1:8795/openapi.json | jq '.info, (.paths | keys)'`,
    response: `{
  "title": "ISyPocket Server API",
  "version": "0.1.0",
  "paths": ["/api/snapshot", "/api/hub", "/api/requests", "/v1/models", "/v1/chat/completions"]
}`,
  },
];

export const IOS_SCREENS = [
  {
    id: "home",
    label: "Inicio",
    darkSrc: "/screenshots/home-dark.png",
    lightSrc: "/screenshots/home-light.png",
    caption: "Resumen diario y compositor directo con las mismas reglas que iMessage.",
  },
  {
    id: "approvals",
    label: "Permisos",
    darkSrc: "/screenshots/approvals-dark.png",
    lightSrc: "/screenshots/approvals-light.png",
    caption: "Tarjetas de aprobación única con cuenta regresiva de 5 minutos y objetivo táctil de 44 pt.",
  },
  {
    id: "receipt",
    label: "Recibos",
    darkSrc: "/screenshots/receipt-dark.png",
    lightSrc: "/screenshots/receipt-light.png",
    caption: "Comprobante verificable por acción completada; sin evidencia nunca se marca hecha.",
  },
  {
    id: "activity",
    label: "Actividad",
    darkSrc: "/screenshots/activity-dark.png",
    lightSrc: "/screenshots/home-light.png",
    caption: "Historial de tareas sin almacenar contenido de mensajes ni números telefónicos.",
  },
  {
    id: "devices",
    label: "Dispositivos",
    darkSrc: "/screenshots/devices-dark.png",
    lightSrc: "/screenshots/approvals-light.png",
    caption: "Vínculo de propiedad del iPhone y reintento automático para tareas en cola offline.",
  },
];
