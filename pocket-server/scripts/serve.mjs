// Run the ISyPocket server. Mocks by default; nothing leaves the machine.
//   POCKET_PORT (default 8787), POCKET_HOST (default 127.0.0.1)
//   POCKET_APP_TOKEN (default: random, printed once)
// Real Linq mode (all three needed; put them in your shell or in .linq.env):
//   LINQ_API_KEY          your Linq key (never printed)
//   LINQ_WEBHOOK_SECRET   written by scripts/linq-subscribe.mjs
//   POCKET_OWNER_HANDLE   your own number/handle as Linq reports it (E.164, e.g. +52...)
// Legacy Nebius fallback (requires POCKET_LEGACY_PROVIDER=nebius plus all three):
//   NEBIUS_API_KEY        your Nebius Token Factory key (never printed)
//   NEBIUS_MODEL          model id (e.g. meta-llama/Meta-Llama-3.1-8B-Instruct)
//   NEBIUS_ALLOW_SPEND=1  explicit opt-in before any token spend
// Temporary NVIDIA NIM dev fixture (optional, never labeled as Nebius):
//   NVIDIA_API_KEY        OpenAI-compatible NIM key from shell or .linq.env (never printed)
//   POCKET_NVIDIA_FIXTURE=1  explicit opt-in to use NIM while Nebius account is pending
//   POCKET_NVIDIA_MODEL   default: nvidia/nemotron-3.5-lightning-30b-a3b
// Real connectors (optional; allowlisted tools only, never shell):
//   POCKET_MCP=1          connect to local isymcp-hub Unix socket (ISyMem, disk, GitHub)
//   POCKET_MCP_SOCKET     optional socket override (default $XDG_RUNTIME_DIR/isymcp/hub.sock)
//   GITHUB_TOKEN          portable GitHub PAT for users without isymcp-hub (never printed)
//   POCKET_GITHUB_REPO    default owner/repo for github_issues / github_create_issue
//   POCKET_AUTO_APPROVE_READS=1  optional: auto-run read-only queries (writes always need approval)
// Image reading over Linq (optional, read-only, off unless the folder is set):
//   POCKET_FLOWSIGHT_DIR  path to a FlowSight checkout (needs flowsight_screen.py)
//   POCKET_FLOWSIGHT_PYTHON  default python3
//   POCKET_LINQ_MEDIA_HOSTS  comma list of hosts images may come from (default cdn.linqapp.com,.linqapp.com)
import { randomBytes } from "node:crypto";
import { RecordingSender, LinqSender } from "../src/linq.mjs";
import { MockPlanner, NebiusPlanner } from "../src/planner.mjs";
import { SimulatedDevice } from "../src/device.mjs";
import { McpDevice, IsyMcpHubClient, GitHubRestClient, defaultMcpSocket } from "../src/mcp.mjs";
import { PocketMcpHub } from "../src/pocket_hub.mjs";
import { HeartbeatScheduler, DEFAULT_JOBS_FILE } from "../src/heartbeat.mjs";
import { SubagentManager } from "../src/subagents.mjs";
import { ConsoleOrchestrator } from "../src/consoles.mjs";
import { RsaApprovalVault, DEFAULT_VAULT_FILE } from "../src/vault.mjs";
import { SandboxWorkspace, DEFAULT_SANDBOX_ROOT } from "../src/sandbox.mjs";
import { AutonomousSandboxAgent } from "../src/agent.mjs";
import { ConversationalResponder } from "../src/chat.mjs";
import { resolveLlmProvider } from "../src/llm_provider.mjs";
import { TaskService } from "../src/tasks.mjs";
import { FlowSightRunner, LinqImageAnalyzer } from "../src/flowsight.mjs";
import { parseHostList } from "../src/linq_media.mjs";
import { createPocketServer } from "../src/server.mjs";
import { loadLocalEnv } from "../src/env.mjs";
import { trackShipmasUser } from "../src/shipmas.mjs";
import { PublicSandboxService } from "../src/public_sandbox.mjs";

const env = process.env;
const loaded = env.POCKET_MOCK_ONLY === "1" ? [] : loadLocalEnv();
const port = Number(env.POCKET_PORT ?? 8787);
const host = env.POCKET_HOST ?? "127.0.0.1";
const appToken = env.POCKET_APP_TOKEN ?? randomBytes(16).toString("hex");

const wantsLinq = Boolean(env.LINQ_API_KEY);
if (wantsLinq) {
  const missing = ["LINQ_WEBHOOK_SECRET", "POCKET_OWNER_HANDLE"].filter((k) => !env[k]);
  if (missing.length) {
    console.error(`Linq mode needs: ${missing.join(", ")}. Run scripts/linq-subscribe.mjs first, and set your handle.`);
    process.exit(1);
  }
}
const ownerHandle = wantsLinq ? env.POCKET_OWNER_HANDLE : "+15550000001"; // fictional in mock mode
const webhookSecret = env.LINQ_WEBHOOK_SECRET ?? "whsec_" + randomBytes(24).toString("base64");
const sender = wantsLinq ? new LinqSender({ apiKey: env.LINQ_API_KEY, log: (m) => console.error(m) }) : new RecordingSender();

const llmProvider = resolveLlmProvider(env);
const planner = llmProvider.enabled
  ? new NebiusPlanner({
      apiKey: llmProvider.apiKey,
      model: llmProvider.model,
      allowSpend: true,
      baseUrl: llmProvider.baseUrl,
      extraBody: llmProvider.extraBody,
      providerName: llmProvider.providerName,
    })
  : new MockPlanner();

const mockOnly = env.POCKET_MOCK_ONLY === "1";
const wantsMcp = !mockOnly && env.POCKET_MCP === "1";
const wantsIsyMcpConsoles = !mockOnly && env.POCKET_ISYMCP_CONSOLES === "1";
const wantsPocketHub = !mockOnly && env.POCKET_HUB !== "0";
const wantsGitHubRest = !mockOnly && Boolean(env.GITHUB_TOKEN);
const wantsSandbox = !mockOnly && env.POCKET_SANDBOX !== "0" && (wantsLinq || wantsPocketHub || wantsMcp || wantsGitHubRest || llmProvider.enabled);
const autoApproveReads = !mockOnly && env.POCKET_AUTO_APPROVE_READS === "1";

const vault = mockOnly ? null : new RsaApprovalVault({
  vaultFile: env.POCKET_VAULT_FILE || DEFAULT_VAULT_FILE,
  yoloTtlMs: Number(env.POCKET_YOLO_MINUTES ?? 15) * 60_000,
});

const sandboxWorkspace = wantsSandbox
  ? new SandboxWorkspace({ root: env.POCKET_SANDBOX_ROOT || DEFAULT_SANDBOX_ROOT })
  : null;
const githubClient = wantsGitHubRest ? new GitHubRestClient({ token: env.GITHUB_TOKEN }) : null;
const pocketHub = wantsPocketHub
  ? new PocketMcpHub({
      sandboxWorkspace,
      githubClient,
      defaultGitHubRepo: env.POCKET_GITHUB_REPO ?? "",
    })
  : null;

const llmAgentOptions = {
  apiKey: llmProvider.apiKey,
  model: llmProvider.model,
  baseUrl: llmProvider.baseUrl,
  extraBody: llmProvider.extraBody,
  providerName: llmProvider.providerName,
};

const sandboxAgent = wantsSandbox
  ? new AutonomousSandboxAgent({
      workspace: sandboxWorkspace,
      hub: pocketHub,
      ...llmAgentOptions,
    })
  : null;

const simulated = new SimulatedDevice({ id: "demo-iphone", owner: "demo-user" });
simulated.name = "iPhone de Daniel";
simulated.model = "Simulado";

const isyMcpClient = (wantsMcp || wantsIsyMcpConsoles)
  ? new IsyMcpHubClient({ socketPath: defaultMcpSocket(env), allowTuiBridge: wantsIsyMcpConsoles })
  : null;

const device = (wantsPocketHub || wantsMcp || wantsGitHubRest || sandboxAgent)
  ? new McpDevice({
      id: "demo-iphone",
      owner: "demo-user",
      pocketHub,
      client: wantsMcp ? isyMcpClient : null,
      githubClient,
      defaultGitHubRepo: env.POCKET_GITHUB_REPO ?? "",
      sandboxAgent,
      fallback: simulated,
    })
  : simulated;

let heartbeat = null;
let subagents = null;
let consoles = null;
let service = null;

const chatResponder = !mockOnly
  ? new ConversationalResponder({
      ...llmAgentOptions,
      getContext: (userId, userText = "") => {
        const short = (s, n = 120) => {
          const clean = String(s ?? "").replace(/\s+/g, " ").trim();
          return clean.length > n ? clean.slice(0, n - 1) + "…" : clean;
        };
        const parts = [];
        if (sandboxWorkspace) {
          try {
            const entries = sandboxWorkspace.ls(".").entries;
            const files = entries.map((e) => `${e.name}(${e.size}B)`).join(", ");
            parts.push(`Archivos en sandbox (${entries.length}): ${files || "vacío"}`);
            const lowerQ = String(userText ?? "").toLowerCase();
            for (const e of entries) {
              if (e.type === "file" && lowerQ.includes(e.name.toLowerCase())) {
                try {
                  const content = sandboxWorkspace.read(e.name).content.slice(0, 700).trim();
                  parts.push(`[Contenido de ${e.name}]:\n${content}`);
                } catch {}
              }
            }
          } catch {}
        }
        if (subagents) {
          const st = subagents.status();
          const list = st.agents.slice(0, 5).map((a) => `${a.id}(${a.role}${a.consoleId ? `/${a.consoleId}` : ""}, ${a.status}): ${short(a.summary || a.error || a.goal, 130)}`).join(" | ");
          parts.push(`Sub-agentes (${st.runningCount} corriendo, ${st.totalCount} total): ${list || "ninguno"}`);
        }
        if (heartbeat) {
          const hs = heartbeat.status();
          const activeW = hs.watches.filter((w) => w.status === "watching").map((w) => `${w.id}(${w.agent}, polls=${w.polls}): ${short(w.label, 80)}`).join(" | ");
          const js = hs.jobs.slice(0, 4).map((j) => `${j.id}(${j.status}): ${short(j.title, 70)}`).join(" | ");
          parts.push(`Heartbeat: ${hs.activeWatchCount} watches activos [${activeW || "ninguno"}], ${hs.activeCount} jobs [${js || "ninguno"}]`);
        }
        if (consoles) {
          const cs = consoles.statusSync();
          parts.push(`CLIs disponibles: [${cs.availableAgents.join(", ")}] (${cs.activeCount} consolas activas)`);
        }
        if (service) {
          const recent = service.snapshot(userId).slice(0, 4).map((t) => `[${t.status}] "${short(t.request, 45)}" -> ${short(t.evidence?.summary || t.reason || "pendiente", 80)}`).join(" | ");
          parts.push(`Últimas tareas: ${recent || "ninguna"}`);
        }
        if (vault) {
          const vs = vault.status();
          parts.push(`Bóveda: ${vs.yoloActive ? "Modo YOLO activo" : vs.configured ? `RSA-2048 activa (${vs.daysRemaining}d)` : "sin frase"}`);
        }
        if (pocketHub) {
          const hd = pocketHub.discover();
          parts.push(`PocketMCP Hub: ${hd.serverCount} servidores (${hd.servers.map((s) => s.server).join(", ")})`);
        }
        return parts.join("\n");
      },
    })
  : null;

const flowSightRunner = env.POCKET_FLOWSIGHT_DIR
  ? new FlowSightRunner({ dir: env.POCKET_FLOWSIGHT_DIR, python: env.POCKET_FLOWSIGHT_PYTHON || "python3" })
  : null;
if (flowSightRunner && !flowSightRunner.available()) console.error("POCKET_FLOWSIGHT_DIR has no flowsight_screen.py; image reading stays off.");
const imageAnalyzer = flowSightRunner?.available()
  ? new LinqImageAnalyzer({ runner: flowSightRunner, allowedHosts: parseHostList(env.POCKET_LINQ_MEDIA_HOSTS) })
  : null;

service = new TaskService({
  identities: new Map([[ownerHandle, { userId: "demo-user", deviceId: "demo-iphone" }]]),
  devices: new Map([["demo-iphone", device]]),
  planner,
  sender,
  vault,
  chatResponder,
  imageAnalyzer,
  autoApproveReads,
  rateLimit: { max: 20, windowMs: 60_000 },
  maxEventAgeMs: 120_000,
});

// Attach Heartbeat, Sub-Agents, and Console Orchestrator into PocketMCP Hub
if (pocketHub) {
  const pushToUser = async (record, text) => {
    const uid = record?.ownerId ?? "demo-user";
    if (chatResponder) chatResponder.remember(uid, "assistant", text);
    const targetChat = record?.chatId || service.lastChatByUser.get(uid) || null;
    if (targetChat) await sender.send(targetChat, text);
  };
  heartbeat = new HeartbeatScheduler({
    jobsFile: env.POCKET_JOBS_FILE || DEFAULT_JOBS_FILE,
    pocketHub,
    onNotify: pushToUser,
    tickMs: Number(env.POCKET_HEARTBEAT_MS ?? 3_000),
  });
  consoles = new ConsoleOrchestrator({
    defaultCwd: sandboxWorkspace?.root ?? DEFAULT_SANDBOX_ROOT,
    wakeUrl: `http://127.0.0.1:${port}/api/heartbeat/wake`,
    heartbeat,
    isymcpDelegate: wantsIsyMcpConsoles
      ? async (payload) => {
          const r = await isyMcpClient.callTuiAction(payload);
          return r.parsed ?? { text: r.text };
        }
      : null,
  });
  subagents = new SubagentManager({
    workspace: sandboxWorkspace,
    pocketHub,
    consoles,
    agentOptions: llmAgentOptions,
    onComplete: pushToUser,
  });
  pocketHub.attachRuntime({ heartbeat, subagents, consoles });
  heartbeat.start();
}
const publicProxySecret = (!mockOnly && env.POCKET_PUBLIC_PROXY_SECRET && env.POCKET_PUBLIC_PROXY_SECRET.length >= 16)
  ? env.POCKET_PUBLIC_PROXY_SECRET
  : null;
const publicSandbox = publicProxySecret
  ? new PublicSandboxService({
      ...llmAgentOptions,
      limitUsd: Number(env.POCKET_PUBLIC_BUDGET_USD ?? 20),
      inputUsdPer1M: Number(env.POCKET_PUBLIC_INPUT_USD_PER_1M ?? 0.5),
      outputUsdPer1M: Number(env.POCKET_PUBLIC_OUTPUT_USD_PER_1M ?? 1.5),
      ...(Number(env.POCKET_PUBLIC_MAX_TOKENS) > 0 ? { maxTokens: Number(env.POCKET_PUBLIC_MAX_TOKENS) } : {}),
      ...(Number(env.POCKET_PUBLIC_LLM_TIMEOUT_MS) > 0 ? { timeoutMs: Number(env.POCKET_PUBLIC_LLM_TIMEOUT_MS) } : {}),
    })
  : null;

const server = createPocketServer({
  service,
  webhookSecret,
  appToken,
  ownerId: "demo-user",
  profile: {
    ownerName: env.POCKET_OWNER_NAME || "Daniel",
    numberLabel: wantsLinq ? env.POCKET_LINQ_NUMBER || "Número pendiente de configurar" : "Número de demo",
  },
  trackUser: mockOnly ? null : trackShipmasUser,
  publicSandbox,
  publicProxySecret,
});
server.listen(port, host, () => {
  const messagingLabel = wantsLinq ? "Linq (real)" : "mock";
  const plannerLabel = llmProvider.label;
  const connectorParts = [];
  if (pocketHub) {
    const hs = pocketHub.discover();
    connectorParts.push(`PocketMCP Hub (${hs.serverCount} servers, ${hs.toolCount} tools)`);
  }
  if (wantsMcp) connectorParts.push("ISyMCP");
  if (wantsGitHubRest) connectorParts.push("GitHub REST");
  if (sandboxAgent) connectorParts.push("Sandbox Agent");
  const executorLabel = connectorParts.length
    ? `${connectorParts.join(" + ")} (real${autoApproveReads ? ", reads auto" : ""})`
    : "iPhone simulated";
  const vaultSt = vault?.status();
  const vaultLabel = vaultSt ? (vaultSt.configured ? `RSA-2048 (${vaultSt.expired ? "EXPIRED" : `${vaultSt.daysRemaining}d left`})` : "RSA-2048 (sin frase)") : "off";
  const conInfo = consoles ? ` · consoles(${consoles.statusSync().backend}): [${consoles.statusSync().availableAgents.join(",") || "none"}]` : "";
  const shipmasLabel = !mockOnly && env.MS_INGEST_KEY ? "on (isypocket-933ae3)" : "off";
  const publicLabel = publicSandbox ? `on (bwrap, $${publicSandbox.ledger.limitUsd.toFixed(2)} cap)` : "off";
  console.log(`ISyPocket server on http://${host}:${port} · messaging: ${messagingLabel} · planner: ${plannerLabel} · executor: ${executorLabel} · vault: ${vaultLabel} · shipmas: ${shipmasLabel} · public-sandbox: ${publicLabel} · images: ${imageAnalyzer ? "FlowSight" : "off"}${conInfo}`);
  if (loaded.length) console.log(`Loaded from .linq.env: ${loaded.join(", ")}`);
  if (!env.POCKET_APP_TOKEN) console.log(`App token for this run: ${appToken}`);
  console.log(`ChatGPT Custom GPT OpenAPI: http://${host}:${port}/openapi.json`);
  console.log(`OpenAI-compatible Sandbox API: http://${host}:${port}/v1/chat/completions`);
  if (host !== "127.0.0.1") console.log("Warning: listening beyond localhost.");
});
