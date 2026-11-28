const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawn } = require("node:child_process");

const PORT = Number(process.env.PORT) || 6700;
const MODELS_DIR = process.env.MODELS_DIR || "C:\\models";
const LLAMA_EXE = process.env.LLAMA_EXE || "C:\\llama.cpp\\llama.exe";
const PRESET_PATH =
  process.env.LLAMA_PRESET_PATH ||
  path.join(os.homedir(), ".gemini", "antigravity", "scratch", "endo", "SCRIPTS", "llama_router_presets.ini");
const PI_LAUNCHER =
  process.env.PI_LAUNCHER ||
  path.join(os.homedir(), ".pi", "agent", "bin", "pi-launcher.js");
const PI_PS1 =
  process.env.PI_PS1 ||
  path.join(os.homedir(), ".pi", "agent", "bin", "pi.ps1");

// Optional engine target: 6700XT.cpp OpenAI-compatible server (n22_serve.exe).
// Disabled implicitly when nothing answers on the URL; llama.cpp stays the default.
const CPP_ENGINE = "6700XT.cpp";
const CPP_URL = (process.env.CPP6700XT_URL || "http://127.0.0.1:8199").replace(/\/+$/, "");
const CPP_PROBE_MS = Number(process.env.CPP6700XT_PROBE_MS) || 5000;

// Managed n22_serve launch settings. Paths are env-overridable so a stub can stand in for tests.
const CPP_URL_OBJ = new URL(CPP_URL);
const CPP_PORT = Number(process.env.CPP6700XT_PORT) || Number(CPP_URL_OBJ.port) || 8199;
const CPP_EXE =
  process.env.CPP6700XT_EXE ||
  path.join(os.homedir(), ".gemini", "antigravity", "scratch", "Taylormade", "build", "n22_serve.exe");
const CPP_CWD =
  process.env.CPP6700XT_CWD ||
  path.join(os.homedir(), ".gemini", "antigravity", "scratch", "Taylormade");
const CPP_STORE_DIR = process.env.CPP6700XT_STORE_DIR || "D:\\taylormade_m4\\store_d1";
const CPP_SPEC = process.env.CPP6700XT_SPEC || path.join("specs", "qwen38_flash_next.model_spec.json");
const CPP_PLE = process.env.CPP6700XT_PLE || "D:\\taylormade_m4\\store\\ple.pler";
const CPP_MAX_TOKENS = Number(process.env.CPP6700XT_MAX_TOKENS) || 128;
const CPP_MAX_SEQ = Number(process.env.CPP6700XT_MAX_SEQ) || 512;
const CPP_START_TIMEOUT_MS = Number(process.env.CPP6700XT_START_TIMEOUT_MS) || 30000;

const DATA_DIR = path.join(__dirname, "data");
const PUBLIC_DIR = path.join(__dirname, "public");
const RUNS_FILE = path.join(DATA_DIR, "rx6700xt_llm_bench.json");

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(PUBLIC_DIR, { recursive: true });

if (!fs.existsSync(RUNS_FILE)) {
  fs.writeFileSync(RUNS_FILE, "[]\n", "utf8");
}

function nowStamp() {
  return new Date().toTimeString().slice(0, 8);
}

function parseQuantTag(filename) {
  const m = filename.match(/(UD-[A-Z0-9_]+|IQ\d_[A-Z0-9_]+|Q\d_[A-Z0-9_]+|Q\d_0|BF16|F16)/i);
  return m ? m[1].toUpperCase() : "GGUF";
}

function formatModelDisplayName(id) {
  return id
    .replace(/-(UD-[A-Z0-9_]+|IQ\d_[A-Z0-9_]+|Q\d_[A-Z0-9_]+|Q\d_0|BF16|F16)$/i, "")
    .replace(/-Instruct$/i, "")
    .replace(/_/g, " ")
    .replace(/-/g, " ")
    .trim() || id;
}

function normalizeQuality(val) {
  const s = String(val || "").trim().toUpperCase();
  if (s === "PASS") return "PASS";
  if (s === "FAIL") return "FAIL";
  return "----";
}

function normalizeRun(item, index = 0) {
  return {
    id: String(item.id || `run-${Date.now()}-${index}`),
    model: String(item.model || "Unknown"),
    engine: String(item.engine || "llama.cpp Vulkan"),
    quant: String(item.quant || "Q4_K_M"),
    ctx: Number(item.ctx) || 32768,
    pp: Number(item.pp) || 0,
    tg: Number(item.tg) || 0,
    ttft: Number(item.ttft) || 0,
    loadSec: Number(item.loadSec) || 0,
    loadState: String(item.loadState || "cold"),
    weightsGb: Number(item.weightsGb) || 0,
    kvGb: Number(item.kvGb) || 0,
    vramPeak: Number(item.vramPeak) || 0,
    ramSpill: Number(item.ramSpill) || 0,
    gpuUtil: Number(item.gpuUtil) || 0,
    tempC: Number(item.tempC) || 0,
    powerW: Number(item.powerW) || 0,
    clkMHz: Number(item.clkMHz) || 0,
    hostMb: Number(item.hostMb) || 0,
    quality: normalizeQuality(item.quality),
    note: String(item.note || ""),
    timestamp: item.timestamp || new Date().toISOString()
  };
}

let runs = [];
function loadRunsFromDisk() {
  try {
    const raw = fs.readFileSync(RUNS_FILE, "utf8");
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      runs = parsed.map((r, i) => normalizeRun(r, i));
      return;
    }
  } catch {}
  runs = [];
}

function saveRunsToDisk() {
  fs.writeFileSync(RUNS_FILE, JSON.stringify(runs, null, 2) + "\n", "utf8");
}

loadRunsFromDisk();

// SSE clients & log ring buffer
const sseClients = new Set();
const logBuffer = [];

function broadcastSSE(event, data) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const client of sseClients) {
    try {
      client.write(payload);
    } catch {
      sseClients.delete(client);
    }
  }
}

function appendLog(line, tone = "main") {
  const entry = { line: String(line), tone, ts: Date.now() };
  logBuffer.push(entry);
  if (logBuffer.length > 200) logBuffer.shift();
  broadcastSSE("log", entry);
}

// Hardware telemetry state
const totalRamGb = Number((os.totalmem() / 1024 ** 3).toFixed(1));
let idleOsVramGb = 0.6;
let cachedHardware = {
  gpuName: "AMD Radeon RX 6700 XT",
  arch: "gfx1031",
  vramTotalGb: 12.0,
  vramUsedGb: 0.6,
  vramUsedMB: 614,
  vramPct: 5,
  sharedGb: 0.0,
  sharedMB: 0,
  gpuUtil: 0,
  memUtil: 0,
  gfxClk: 0,
  memClk: 0,
  gpuTemp: 0,
  hotspotTemp: 0,
  boardPower: 0,
  gfxPower: 0,
  fanRpm: 0,
  fanPct: 0,
  diskReadMBs: 0,
  diskWriteMBs: 0,
  ramTotalGb: totalRamGb,
  ramUsedGb: Number(((os.totalmem() - os.freemem()) / 1024 ** 3).toFixed(1)),
  processes: [],
  telemetryLive: false,
  updatedAt: Date.now()
};

const gpuHistory = new Array(24).fill(0);
const vramHistory = new Array(24).fill(5);

let routerState = {
  online: false,
  url: null,
  managed: false,
  loadedModelIds: [],
  models: [],
  lastChecked: 0
};

let telemetryProc = null;
function startTelemetryWorker() {
  const scriptPath = path.join(__dirname, "telemetry.ps1");
  if (!fs.existsSync(scriptPath)) return;

  telemetryProc = spawn(
    "powershell",
    ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", scriptPath],
    { windowsHide: true }
  );

  let buf = "";
  telemetryProc.stdout.on("data", (chunk) => {
    buf += chunk.toString();
    const lines = buf.split(/\r?\n/);
    buf = lines.pop();

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("{")) continue;
      try {
        const t = JSON.parse(trimmed);
        const vramMB = typeof t.vramMB === "number" && t.vramMB >= 0 ? t.vramMB : 0;
        const sharedMB = typeof t.sharedMB === "number" && t.sharedMB >= 0 ? t.sharedMB : 0;
        const vramUsedGb = Number((vramMB / 1024).toFixed(2));
        const sharedGb = Number((sharedMB / 1024).toFixed(2));
        const vramPct = Math.min(100, Math.round((vramUsedGb / 12.0) * 100));
        const gpuUtil = typeof t.gpuUtil === "number" && t.gpuUtil >= 0 ? t.gpuUtil : 0;
        const procs = Array.isArray(t.processes) ? t.processes : (t.processes ? [t.processes] : []);

        cachedHardware = {
          ...cachedHardware,
          vramUsedMB: vramMB,
          vramUsedGb,
          vramPct,
          sharedMB,
          sharedGb,
          gpuUtil,
          memUtil: typeof t.memUtil === "number" && t.memUtil >= 0 ? t.memUtil : 0,
          gfxClk: typeof t.gfxClk === "number" && t.gfxClk >= 0 ? t.gfxClk : 0,
          memClk: typeof t.memClk === "number" && t.memClk >= 0 ? t.memClk : 0,
          gpuTemp: typeof t.gpuTemp === "number" && t.gpuTemp >= 0 ? t.gpuTemp : 0,
          hotspotTemp: typeof t.hotspotTemp === "number" && t.hotspotTemp >= 0 ? t.hotspotTemp : 0,
          boardPower: typeof t.boardPower === "number" && t.boardPower >= 0 ? t.boardPower : 0,
          gfxPower: typeof t.gfxPower === "number" && t.gfxPower >= 0 ? t.gfxPower : 0,
          fanRpm: typeof t.fanRpm === "number" && t.fanRpm >= 0 ? t.fanRpm : 0,
          fanPct: typeof t.fanPct === "number" && t.fanPct >= 0 ? t.fanPct : 0,
          diskReadMBs: typeof t.diskReadMBs === "number" && t.diskReadMBs >= 0 ? t.diskReadMBs : 0,
          diskWriteMBs: typeof t.diskWriteMBs === "number" && t.diskWriteMBs >= 0 ? t.diskWriteMBs : 0,
          ramUsedGb: Number(((os.totalmem() - os.freemem()) / 1024 ** 3).toFixed(1)),
          processes: procs,
          telemetryLive: true,
          updatedAt: Date.now()
        };

        if (routerState.loadedModelIds.length === 0 && vramUsedGb > 0.1 && vramUsedGb < 2.0) {
          idleOsVramGb = Number(vramUsedGb.toFixed(2));
        }

        gpuHistory.push(Math.max(0, Math.min(100, Math.round(gpuUtil))));
        vramHistory.push(Math.max(0, Math.min(100, vramPct)));
        if (gpuHistory.length > 24) gpuHistory.shift();
        if (vramHistory.length > 24) vramHistory.shift();

        broadcastSSE("telemetry", {
          hardware: cachedHardware,
          gpuHistory,
          vramHistory
        });
      } catch {}
    }
  });

  telemetryProc.stderr.on("data", (chunk) => {
    const msg = chunk.toString().trim();
    if (msg) appendLog(`[${nowStamp()}] W telemetry: ${msg}`, "amber");
  });

  telemetryProc.on("exit", () => {
    cachedHardware.telemetryLive = false;
    telemetryProc = null;
    setTimeout(startTelemetryWorker, 3000);
  });
}

startTelemetryWorker();

// Router probing and lifecycle
let managedRouterProc = null;
let lastLoadedModelId = null;

function getCandidateRouterUrls() {
  const list = [process.env.ROUTER_URL, "http://10.10.10.1:9931", "http://127.0.0.1:9931"].filter(Boolean);
  return [...new Set(list)];
}

async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 1500) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: ctrl.signal });
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch {}
    return { ok: res.ok, status: res.status, data, text };
  } finally {
    clearTimeout(timer);
  }
}

async function probeRouter() {
  const candidates = getCandidateRouterUrls();
  const prevOnline = routerState.online;
  const prevUrl = routerState.url;
  const prevLoaded = routerState.loadedModelIds.join(",");

  for (const baseUrl of candidates) {
    try {
      const r = await fetchJsonWithTimeout(`${baseUrl}/v1/models`, {}, 1200);
      if (r.ok && r.data) {
        const models = Array.isArray(r.data.data) ? r.data.data : (Array.isArray(r.data.models) ? r.data.models : []);
        const loadedModelIds = models
          .filter((m) => m.status?.value === "loaded")
          .map((m) => m.id);
        if (loadedModelIds.length > 0) lastLoadedModelId = loadedModelIds[0];

        routerState = {
          online: true,
          url: baseUrl,
          managed: !!managedRouterProc,
          loadedModelIds,
          models,
          lastChecked: Date.now()
        };

        if (!prevOnline || prevUrl !== baseUrl || prevLoaded !== loadedModelIds.join(",")) {
          broadcastSSE("router_status", routerState);
        }
        return routerState;
      }
    } catch {}
  }

  routerState = {
    online: false,
    url: null,
    managed: !!managedRouterProc,
    loadedModelIds: [],
    models: [],
    lastChecked: Date.now()
  };
  if (prevOnline) {
    broadcastSSE("router_status", routerState);
  }
  return routerState;
}

setInterval(() => {
  probeRouter().catch(() => {});
}, 5000);
probeRouter().catch(() => {});

// 6700XT.cpp (n22_serve.exe) probing: /health first, then /v1/models for the served model id.
let managedCppProc = null;
let cppLaunch = null;
let smokeActive = false;
let cppState = {
  engine: CPP_ENGINE,
  url: CPP_URL,
  online: false,
  ready: false,
  busy: false,
  managed: false,
  pid: null,
  health: null,
  healthStatus: "unknown",
  healthModel: null,
  healthEngine: null,
  models: [],
  loadedModelIds: [],
  lastChecked: 0,
  lastError: null
};
let cppLastOnlineAt = 0;

function cppHealthyFromBody(data) {
  if (!data || typeof data !== "object") {
    return { ready: true, status: "ok", busy: false, model: null, engine: null };
  }
  const raw = data.status ?? data.state ?? data.result ?? data.message;
  const status = typeof raw === "string" ? raw.toLowerCase() : "";
  // n22_serve reports live generation state directly: {"status":"ok","busy":true|false,...}
  const busy = data.busy === true || data.is_busy === true || data.generating === true;
  const baseReady = !status || /^(ok|okay|healthy|ready|up|running|idle|loaded)$/i.test(status);
  return {
    ready: baseReady && !busy,
    status: busy ? "busy" : (status || "ok"),
    busy,
    model: typeof data.model === "string" && data.model ? data.model : null,
    engine: typeof data.engine === "string" && data.engine ? data.engine : null
  };
}

async function probeCppEngine() {
  const prevOnline = cppState.online;
  const prevKey = `${cppState.online}|${cppState.ready}|${cppState.busy}|${cppState.healthStatus}|${cppState.models.map((m) => m.id).join(",")}`;

  let online = false;
  let ready = false;
  let busy = false;
  let health = null;
  let healthStatus = "offline";
  let healthModel = null;
  let healthEngine = null;
  let models = [];
  let lastError = null;
  let timedOut = false;

  try {
    const h = await fetchJsonWithTimeout(`${CPP_URL}/health`, {}, 1200);
    if (h.ok) {
      const parsed = cppHealthyFromBody(h.data);
      online = true;
      ready = parsed.ready;
      busy = parsed.busy;
      health = h.data ?? (h.text || null);
      healthStatus = parsed.status;
      healthModel = parsed.model;
      healthEngine = parsed.engine;
    } else {
      lastError = `GET /health -> HTTP ${h.status}`;
    }
  } catch (err) {
    timedOut = err.name === "AbortError";
    lastError = `GET /health -> ${timedOut ? "timeout" : err.message}`;
  }

  try {
    const m = await fetchJsonWithTimeout(`${CPP_URL}/v1/models`, {}, 1500);
    if (m.ok) {
      const list = Array.isArray(m.data?.data) ? m.data.data : (Array.isArray(m.data?.models) ? m.data.models : []);
      models = list.map((item) => ({ id: String(item.id || item.name || "model") }));
      if (!online) {
        // /health may be absent on older builds; a live /v1/models still means the server is up.
        online = true;
        ready = true;
        healthStatus = "models-only";
        lastError = null;
      }
    } else if (online) {
      lastError = `GET /v1/models -> HTTP ${m.status}`;
    }
  } catch (err) {
    const to = err.name === "AbortError";
    timedOut = timedOut || to;
    if (online) lastError = `GET /v1/models -> ${to ? "timeout" : err.message}`;
  }

  // Fall back to the model name /health advertises when /v1/models is missing or empty.
  if (models.length === 0 && healthModel) {
    models = [{ id: healthModel }];
  }

  // A busy single-slot server can still stall probes on older builds (no concurrent /health).
  // Report that as busy (reachable, not ready) instead of falsely claiming it went offline.
  if (!online && timedOut && cppLastOnlineAt && Date.now() - cppLastOnlineAt < 15000) {
    online = true;
    ready = false;
    busy = true;
    healthStatus = "busy";
    models = cppState.models;
  }
  if (online && ready) cppLastOnlineAt = Date.now();

  cppState = {
    engine: CPP_ENGINE,
    url: CPP_URL,
    online,
    ready: online && ready,
    busy,
    managed: !!managedCppProc,
    pid: managedCppProc ? managedCppProc.pid : null,
    health,
    healthStatus,
    healthModel,
    healthEngine,
    models,
    loadedModelIds: models.map((m) => m.id),
    lastChecked: Date.now(),
    lastError
  };

  const key = `${cppState.online}|${cppState.ready}|${cppState.busy}|${cppState.managed}|${cppState.pid}|${cppState.healthStatus}|${cppState.models.map((m) => m.id).join(",")}`;
  if (prevOnline !== cppState.online) {
    if (cppState.online) {
      appendLog(`[${nowStamp()}] I n22_serve: online at ${CPP_URL} (${models.length} models, ${healthStatus})`, "bright");
    } else {
      appendLog(`[${nowStamp()}] I n22_serve: offline at ${CPP_URL}${lastError ? ` (${lastError})` : ""}`, "dim");
    }
  }
  if (prevKey !== key) broadcastSSE("cpp_status", cppState);
  return cppState;
}

setInterval(() => {
  probeCppEngine().catch(() => {});
}, CPP_PROBE_MS);
probeCppEngine().catch(() => {});

function mapCppModelsToScan(state) {
  return (state.models || []).map((m) => ({
    id: m.id,
    filename: m.id,
    name: formatModelDisplayName(m.id),
    quant: parseQuantTag(m.id),
    sizeGb: 0,
    fullPath: null,
    loaded: true,
    statusValue: "loaded"
  }));
}

// ---- Managed n22_serve lifecycle -------------------------------------------------
function buildCppArgs(maxLayers) {
  const args = [
    String(CPP_PORT),
    "--graph",
    "--store-dir", CPP_STORE_DIR,
    "--spec", CPP_SPEC,
    "--ple", CPP_PLE
  ];
  if (maxLayers) args.push("--max-layers", String(maxLayers));
  args.push("--max-tokens", String(CPP_MAX_TOKENS), "--max-seq", String(CPP_MAX_SEQ));
  return args;
}

function httpError(message, statusCode) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

async function startCppEngine(opts = {}) {
  let maxLayers = null;
  if (opts.maxLayers !== undefined && opts.maxLayers !== null && String(opts.maxLayers).trim() !== "") {
    maxLayers = Number(opts.maxLayers);
    if (!Number.isInteger(maxLayers) || maxLayers < 1 || maxLayers > 200) {
      throw httpError("maxLayers must be an integer between 1 and 200", 400);
    }
  }

  const current = await probeCppEngine();
  if (current.online) {
    appendLog(`[${nowStamp()}] I n22_serve: already answering on ${CPP_URL}; not starting another`, "dim");
    return { ok: true, alreadyRunning: true, managed: current.managed, ...current };
  }
  if (managedCppProc) throw httpError("Managed n22_serve process is already starting", 409);

  if (!fs.existsSync(CPP_EXE)) throw httpError(`n22_serve executable not found at ${CPP_EXE}`, 404);
  if (!fs.existsSync(CPP_CWD)) throw httpError(`n22_serve working directory not found: ${CPP_CWD}`, 404);

  const args = buildCppArgs(maxLayers);
  // A .js executable is treated as a Node stub (used for tests and node-based servers).
  const isNodeScript = /\.(c|m)?js$/i.test(CPP_EXE);
  const cmd = isNodeScript ? process.execPath : CPP_EXE;
  const spawnArgs = isNodeScript ? [CPP_EXE, ...args] : args;

  appendLog(`[${nowStamp()}] I n22_serve: starting ${CPP_EXE} ${args.join(" ")} (cwd=${CPP_CWD})`, "bright");

  let earlyExitCode = null;
  const lastErrLines = [];
  let proc;
  try {
    proc = spawn(cmd, spawnArgs, { cwd: CPP_CWD, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  } catch (err) {
    throw httpError(`Failed to spawn n22_serve: ${err.message}`, 500);
  }
  managedCppProc = proc;
  cppLaunch = {
    pid: proc.pid,
    exe: CPP_EXE,
    args,
    cwd: CPP_CWD,
    port: CPP_PORT,
    maxLayers,
    startedAt: new Date().toISOString()
  };

  const handleChunk = (chunk, isErr = false) => {
    const lines = chunk.toString("utf8").split(/\r?\n/).map((l) => l.trimEnd()).filter(Boolean);
    for (const line of lines) {
      if (isErr) {
        lastErrLines.push(line);
        if (lastErrLines.length > 20) lastErrLines.shift();
      }
      const tone = /error|failed|fatal|abort/i.test(line)
        ? "amber"
        : /listen|ready|loaded|online/i.test(line)
          ? "bright"
          : "dim";
      appendLog(`[${nowStamp()}] n22 ${line}`, tone);
    }
  };

  proc.stdout.on("data", (c) => handleChunk(c, false));
  proc.stderr.on("data", (c) => handleChunk(c, true));
  proc.on("error", (err) => {
    earlyExitCode = -1;
    lastErrLines.push(err.message);
    appendLog(`[${nowStamp()}] W n22_serve spawn error: ${err.message}`, "amber");
  });
  proc.on("exit", (code) => {
    earlyExitCode = code;
    if (managedCppProc === proc) {
      managedCppProc = null;
      cppLaunch = null;
    }
    appendLog(`[${nowStamp()}] W n22_serve exited with code ${code}`, "amber");
    probeCppEngine().catch(() => {});
  });

  const deadline = Date.now() + CPP_START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (earlyExitCode !== null) {
      throw httpError(
        `n22_serve exited early (code ${earlyExitCode}): ${lastErrLines.slice(-4).join(" | ")}`,
        500
      );
    }
    const state = await probeCppEngine();
    if (state.online) {
      appendLog(`[${nowStamp()}] I n22_serve: online at ${state.url} (pid ${proc.pid})`, "bright");
      return { ok: true, managed: true, pid: proc.pid, args, launch: cppLaunch, ...state };
    }
    await new Promise((r) => setTimeout(r, 400));
  }

  throw httpError(
    `Timed out after ${CPP_START_TIMEOUT_MS} ms waiting for n22_serve on ${CPP_URL}. The process may still be loading; check the log or stop it.`,
    504
  );
}

async function stopCppEngine() {
  if (!managedCppProc) {
    return { ok: false, message: "No dashboard-managed n22_serve process is running" };
  }
  const pid = managedCppProc.pid;
  try {
    managedCppProc.kill();
  } catch {}
  managedCppProc = null;
  cppLaunch = null;
  appendLog(`[${nowStamp()}] I n22_serve: stopping managed process (pid ${pid})`, "dim");

  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const st = await probeCppEngine();
    if (!st.online) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  if (cppState.online) {
    appendLog(`[${nowStamp()}] W n22_serve: still answering on ${CPP_URL} after stop request`, "amber");
  }
  return { ok: true, pid, online: cppState.online, state: cppState };
}

// ---- First Light smoke test ------------------------------------------------------
// One short streamed completion (max_tokens=32, temperature=0). Never touches the runs store.
const CPP_SMOKE_PROMPT = "Reply with one short sentence confirming you are alive and ready.";
const CPP_SMOKE_MAX_TOKENS = 32;

async function runCppSmokeTest(opts = {}) {
  if (smokeActive) throw httpError("A First Light smoke test is already running", 409);
  if (activeBench) throw httpError("A benchmark is already running; wait for it to finish", 409);
  smokeActive = true;
  try {
    return await runCppSmokeTestInner(opts);
  } finally {
    smokeActive = false;
  }
}

async function runCppSmokeTestInner(opts = {}) {
  const st = await probeCppEngine();
  if (!st.online) {
    throw httpError(
      `6700XT.cpp (n22_serve.exe) is not reachable on ${CPP_URL}${st.lastError ? ` [${st.lastError}]` : ""}. Start n22 first.`,
      503
    );
  }
  if (!st.ready) {
    throw httpError(
      `6700XT.cpp reports busy=true (generation in flight); retry the smoke test once /health returns busy:false.`,
      503
    );
  }

  const modelId = st.loadedModelIds[0] || st.healthModel || "default";
  const prompt = String(opts.prompt || CPP_SMOKE_PROMPT).slice(0, 500);
  const maxTokens = CPP_SMOKE_MAX_TOKENS;
  const t0 = performance.now();

  appendLog(`[${nowStamp()}] I first-light: POST ${st.url}/v1/chat/completions (model=${modelId}, max_tokens=${maxTokens}, temp=0, stream)`, "bright");

  try {
    const ctrl = new AbortController();
    const killer = setTimeout(() => ctrl.abort(), 60000);
    try {
      const res = await fetch(`${st.url}/v1/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: modelId,
          messages: [{ role: "user", content: prompt }],
          max_tokens: maxTokens,
          temperature: 0,
          seed: 6700,
          stream: true
        }),
        signal: ctrl.signal
      });

      if (!res.ok) {
        const errTxt = await res.text();
        throw httpError(`6700XT.cpp returned HTTP ${res.status}: ${errTxt.slice(0, 300)}`, 502);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder("utf-8");
      let sseBuf = "";
      let text = "";
      let nGen = 0;
      let ttftMs = null;
      let firstTokenAt = null;
      const tokenTimes = [];
      let lastEmit = 0;

      const emitProgress = (final = false) => {
        const now = performance.now();
        if (!final && now - lastEmit < 100) return;
        lastEmit = now;
        const genSec = firstTokenAt ? Math.max(0.05, (now - firstTokenAt) / 1000) : 0;
        const tg = nGen > 1 ? (nGen - 1) / genSec : 0;
        broadcastSSE(final ? "smoke_complete" : "smoke_progress", {
          engine: CPP_ENGINE,
          model: modelId,
          text,
          nGen,
          ttftMs: ttftMs === null ? null : Math.round(ttftMs),
          tg: Number(tg.toFixed(2)),
          elapsedMs: Math.round(now - t0),
          done: final
        });
      };

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        sseBuf += decoder.decode(value, { stream: true });
        const parts = sseBuf.split(/\r?\n/);
        sseBuf = parts.pop();

        for (const rawLine of parts) {
          const line = rawLine.trim();
          if (!line.startsWith("data:")) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === "[DONE]") continue;

          let chunk;
          try { chunk = JSON.parse(payload); } catch { continue; }
          const delta = chunk.choices?.[0]?.delta;
          const piece = delta?.content ?? delta?.reasoning_content ?? "";
          if (!piece) continue;

          const now = performance.now();
          if (firstTokenAt === null) {
            firstTokenAt = now;
            ttftMs = now - t0;
          }
          text += piece;
          nGen += 1;
          tokenTimes.push(now);
          emitProgress(false);
        }
      }

      clearTimeout(killer);
      const endNow = performance.now();
      const genSec = firstTokenAt ? Math.max(0.05, (endNow - firstTokenAt) / 1000) : 0;
      const tg = nGen > 1 ? (nGen - 1) / genSec : 0;
      const ttft = ttftMs === null ? Math.round(endNow - t0) : Math.round(ttftMs);
      const cleanText = text.replace(/\s+/g, " ").trim();

      emitProgress(true);
      appendLog(
        `[${nowStamp()}] I first-light: OK · ${nGen} tok · TTFT ${ttft} ms · ${tg.toFixed(2)} t/s · "${cleanText.slice(0, 220)}"`,
        "bright"
      );

      return {
        ok: true,
        engine: CPP_ENGINE,
        model: modelId,
        prompt,
        maxTokens,
        text: cleanText,
        nGen,
        ttftMs: ttft,
        tg: Number(tg.toFixed(2)),
        elapsedMs: Math.round(endNow - t0),
        stored: false
      };
    } catch (err) {
      clearTimeout(killer);
      if (err.name === "AbortError") {
        throw httpError("First Light smoke test timed out after 60 s", 504);
      }
      throw err;
    }
  } catch (err) {
    appendLog(`[${nowStamp()}] W first-light: ${err.message}`, "amber");
    throw err;
  }
}

function hasLocalIp(targetIp) {
  const ifaces = os.networkInterfaces();
  for (const entries of Object.values(ifaces)) {
    for (const info of entries || []) {
      if (info.family === "IPv4" && info.address === targetIp) return true;
    }
  }
  return false;
}

async function startRouter() {
  const current = await probeRouter();
  if (current.online) {
    return { ok: true, alreadyRunning: true, ...current };
  }
  if (!fs.existsSync(LLAMA_EXE)) {
    throw new Error(`llama.exe not found at ${LLAMA_EXE}`);
  }
  if (managedRouterProc) {
    throw new Error("Managed router process is already starting");
  }

  const bindHost = hasLocalIp("10.10.10.1") ? "10.10.10.1" : "127.0.0.1";
  const args = [
    "serve",
    "--models-dir", MODELS_DIR,
    "--models-max", "1",
    "--host", bindHost,
    "--port", "9931",
    "--metrics",
    "--slots",
    "--seed", "6700"
  ];

  if (fs.existsSync(PRESET_PATH)) {
    args.push("--models-preset", PRESET_PATH);
  } else {
    args.push("-ngl", "all", "-c", "32768", "-fa", "on", "--cache-type-k", "q4_0", "--cache-type-v", "q4_0", "--jinja");
  }

  appendLog(`[${nowStamp()}] I router: starting llama.exe serve on http://${bindHost}:9931`, "bright");

  let earlyExitCode = null;
  let lastErrLines = [];
  const proc = spawn(LLAMA_EXE, args, {
    cwd: path.dirname(LLAMA_EXE),
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"]
  });
  managedRouterProc = proc;

  const handleChunk = (chunk, isErr = false) => {
    const lines = chunk.toString("utf8").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    for (const line of lines) {
      if (isErr) {
        lastErrLines.push(line);
        if (lastErrLines.length > 20) lastErrLines.shift();
      }
      const tone = line.includes("error") || line.includes("failed") ? "amber" : line.includes("listening") || line.includes("loaded") ? "bright" : "dim";
      appendLog(`[${nowStamp()}] ${line}`, tone);
    }
  };

  proc.stdout.on("data", (c) => handleChunk(c, false));
  proc.stderr.on("data", (c) => handleChunk(c, true));
  proc.on("exit", (code) => {
    earlyExitCode = code;
    if (managedRouterProc === proc) managedRouterProc = null;
    appendLog(`[${nowStamp()}] W router exited with code ${code}`, "amber");
    probeRouter().catch(() => {});
  });

  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (earlyExitCode !== null) {
      throw new Error(`llama.exe serve exited early (code ${earlyExitCode}): ${lastErrLines.slice(-4).join(" | ")}`);
    }
    const state = await probeRouter();
    if (state.online) {
      appendLog(`[${nowStamp()}] I router: online at ${state.url} (${state.models.length} models)`, "bright");
      return { ok: true, ...state };
    }
    await new Promise((r) => setTimeout(r, 500));
  }

  throw new Error("Timed out waiting for llama.exe router on port 9931");
}

function stopRouter() {
  if (!managedRouterProc) {
    return { ok: false, message: "No dashboard-managed router process is running" };
  }
  try {
    managedRouterProc.kill();
  } catch {}
  managedRouterProc = null;
  routerState = { ...routerState, online: false, managed: false, loadedModelIds: [] };
  broadcastSSE("router_status", routerState);
  appendLog(`[${nowStamp()}] I router: stopped managed llama.exe serve`, "dim");
  return { ok: true };
}

// Model scanner
function scanModels() {
  try {
    if (!fs.existsSync(MODELS_DIR)) return [];
    const routerById = new Map((routerState.models || []).map((m) => [String(m.id).toLowerCase(), m]));
    return fs.readdirSync(MODELS_DIR)
      .filter((f) => f.toLowerCase().endsWith(".gguf"))
      .sort((a, b) => a.localeCompare(b))
      .map((file) => {
        const fullPath = path.join(MODELS_DIR, file);
        const stat = fs.statSync(fullPath);
        const id = file.replace(/\.gguf$/i, "");
        const rm = routerById.get(id.toLowerCase());
        const statusValue = rm?.status?.value || "unloaded";
        return {
          id,
          filename: file,
          name: formatModelDisplayName(id),
          quant: parseQuantTag(file),
          sizeGb: Number((stat.size / 1024 ** 3).toFixed(2)),
          fullPath,
          loaded: statusValue === "loaded",
          statusValue
        };
      });
  } catch {
    return [];
  }
}

// VRAM Guard unload
async function unloadAllModels() {
  const st = await probeRouter();
  if (!st.online || !st.url) {
    appendLog(`[${nowStamp()}] I vram_guard: router offline; VRAM at ${cachedHardware.vramUsedGb.toFixed(2)} GiB`, "dim");
    return [];
  }

  const targets = new Set(st.loadedModelIds);
  if (targets.size === 0 && lastLoadedModelId) {
    targets.add(lastLoadedModelId);
  }

  const unloaded = [];
  for (const id of targets) {
    try {
      const res = await fetchJsonWithTimeout(
        `${st.url}/models/unload`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ model: id })
        },
        8000
      );
      if (res.ok) {
        unloaded.push(id);
        appendLog(`[${nowStamp()}] I vram_guard: unloaded ${id} -> VRAM settling`, "dim");
      }
    } catch {}
  }

  lastLoadedModelId = null;
  const unloadDeadline = Date.now() + 3500;
  while (Date.now() < unloadDeadline) {
    const after = await probeRouter();
    if (!after.online || after.loadedModelIds.length === 0) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  // Wait briefly for telemetry.ps1 to emit a post-unload sample
  const tickBefore = cachedHardware.updatedAt;
  const tickDeadline = Date.now() + 1800;
  while (Date.now() < tickDeadline && cachedHardware.updatedAt === tickBefore) {
    await new Promise((r) => setTimeout(r, 150));
  }
  return unloaded;
}

// Active benchmark state
let activeBench = null;
let taskCounter = 150000;

async function waitForUnloaded(routerUrl, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const st = await probeRouter();
    if (!st.online || st.loadedModelIds.length === 0) return true;
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

async function runBenchmark(opts = {}) {
  if (activeBench) {
    const err = new Error("A benchmark run is already in progress");
    err.statusCode = 409;
    throw err;
  }
  if (smokeActive) {
    const err = new Error("A First Light smoke test is running; wait for it to finish");
    err.statusCode = 409;
    throw err;
  }

  const engine = String(opts.engine || "llama.cpp Vulkan");
  const ctx = Number(opts.ctx) || 32768;
  const vramGuard = opts.vramGuard !== false;
  const maxTokens = Math.max(16, Math.min(1024, Number(opts.maxTokens) || 192));
  const prompt = String(
    opts.prompt ||
      "Write a short, clear Python function to compute SHA-256 of a file in chunks, and explain why chunking matters in 3 bullet points."
  );

  let targetBaseUrl = null;
  let models = scanModels();
  let selectedModel = models.find((m) => m.id === opts.modelId) || models[0];

  if (engine === "llama.cpp Vulkan") {
    let st = await probeRouter();
    if (!st.online) {
      if (opts.autoStartRouter !== false) {
        st = await startRouter();
      } else {
        const err = new Error("llama.cpp router on port 9931 is offline. Start router first.");
        err.statusCode = 503;
        throw err;
      }
    }
    targetBaseUrl = st.url;
    models = scanModels();
    selectedModel = models.find((m) => m.id === opts.modelId) || models[0];
    if (!selectedModel) {
      const err = new Error(`No .gguf models found in ${MODELS_DIR}`);
      err.statusCode = 404;
      throw err;
    }
  } else if (engine === CPP_ENGINE) {
    const st = await probeCppEngine();
    if (!st.online) {
      const err = new Error(
        `6700XT.cpp (n22_serve.exe) is not reachable on ${CPP_URL}${st.lastError ? ` [${st.lastError}]` : ""}. Start n22_serve.exe first or switch Engine to llama.cpp Vulkan.`
      );
      err.statusCode = 503;
      throw err;
    }
    if (!st.ready) {
      const why = st.busy
        ? "reports busy=true in /health (a generation is in flight)"
        : `reports state "${st.healthStatus}"`;
      const err = new Error(
        `6700XT.cpp server on ${CPP_URL} ${why}; refusing to benchmark mid-generation. Retry once /health returns busy:false, or switch Engine to llama.cpp Vulkan.`
      );
      err.statusCode = 503;
      throw err;
    }
    targetBaseUrl = st.url;
    models = mapCppModelsToScan(st);
    selectedModel =
      models.find((m) => m.id === opts.modelId) ||
      models.find((m) => m.id === lastLoadedModelId) ||
      models[0] ||
      null;
    if (!selectedModel) {
      const fallbackId = String(opts.modelId || "6700XT.cpp-server-default");
      selectedModel = {
        id: fallbackId,
        filename: fallbackId,
        name: formatModelDisplayName(fallbackId) || fallbackId,
        quant: parseQuantTag(fallbackId),
        sizeGb: 0,
        fullPath: null,
        loaded: true,
        statusValue: "loaded"
      };
    }
  } else if (engine === "PROMETHEVS") {
    const promUrl = process.env.PROMETHEVS_URL || "http://127.0.0.1:8100";
    try {
      const probe = await fetchJsonWithTimeout(`${promUrl}/health`, {}, 1200);
      if (!probe.ok) throw new Error("unhealthy");
      targetBaseUrl = promUrl;
    } catch {
      const err = new Error(`PROMETHEVS server is not active on ${promUrl}. Start PROMETHEVS first or switch Engine to llama.cpp Vulkan.`);
      err.statusCode = 503;
      throw err;
    }
  } else {
    const envMap = {
      "llama.cpp ROCm": "ROCM_URL",
      "Strata": "STRATA_URL",
      "Strata-HotRod": "STRATA_HOTROD_URL"
    };
    const envKey = envMap[engine];
    const customUrl = envKey ? process.env[envKey] : null;
    if (!customUrl) {
      const err = new Error(`${engine} backend is not currently active on SANDBOX (no ${envKey || "endpoint"} configured). Switch Engine to llama.cpp Vulkan to benchmark local GGUFs.`);
      err.statusCode = 503;
      throw err;
    }
    try {
      const probe = await fetchJsonWithTimeout(`${customUrl}/v1/models`, {}, 1200);
      if (!probe.ok) throw new Error("offline");
      targetBaseUrl = customUrl;
    } catch {
      const err = new Error(`${engine} endpoint ${customUrl} is unreachable.`);
      err.statusCode = 503;
      throw err;
    }
  }

  const modelId = selectedModel ? selectedModel.id : (opts.modelId || "default");
  const modelName = selectedModel ? selectedModel.name : modelId;
  const quant = opts.quant && opts.quant !== "AUTO" ? String(opts.quant) : (selectedModel?.quant || "Q4_K_M");

  const abortCtrl = new AbortController();
  taskCounter += 1;
  const taskId = taskCounter;
  activeBench = { abortCtrl, modelId, modelName, engine, taskId };

  try {
    let loadState = "cold";
    let loadSec = 0;

    if (engine === "llama.cpp Vulkan") {
      const stBefore = await probeRouter();
      const alreadyLoaded = stBefore.loadedModelIds.includes(modelId);

      if (vramGuard) {
        if (stBefore.loadedModelIds.length > 0) {
          await unloadAllModels();
          await waitForUnloaded(targetBaseUrl, 4000);
        }
        loadState = "cold";
      } else {
        loadState = alreadyLoaded ? "warm" : "cold";
      }

      if (vramGuard || !alreadyLoaded) {
        appendLog(`[${nowStamp()}] I llama-server: loading ${modelId} (ctx=${ctx}, seed=6700) on gfx1031`, "bright");
        const tLoad0 = performance.now();
        try {
          const loadRes = await fetchJsonWithTimeout(
            `${targetBaseUrl}/models/load`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ model: modelId }),
              signal: abortCtrl.signal
            },
            120000
          );
          if (loadRes.ok) {
            // /models/load can return immediately while the router loads in the background; poll until loaded
            const loadDeadline = Date.now() + 90000;
            while (Date.now() < loadDeadline) {
              if (abortCtrl.signal.aborted) break;
              const stNow = await probeRouter();
              if (stNow.loadedModelIds.includes(modelId)) break;
              await new Promise((r) => setTimeout(r, 250));
            }
            loadSec = Number(((performance.now() - tLoad0) / 1000).toFixed(2));
            lastLoadedModelId = modelId;
          }
        } catch (e) {
          if (e.name === "AbortError") throw e;
        }
      } else {
        appendLog(`[${nowStamp()}] I llama-server: ${modelId} already warm in VRAM`, "dim");
      }
    } else {
      if (engine === CPP_ENGINE) {
        loadState = "warm";
        appendLog(`[${nowStamp()}] I n22_serve: benchmarking ${modelId} on ${targetBaseUrl} (ctx=${ctx}, seed=6700)`, "bright");
      } else {
        appendLog(`[${nowStamp()}] I ${engine}: benchmarking ${modelId} on ${targetBaseUrl}`, "bright");
      }
    }

    let peakVramGb = cachedHardware.vramUsedGb || 0.6;
    let peakSpillGb = cachedHardware.sharedGb || 0;
    let peakUtil = cachedHardware.gpuUtil || 0;
    let peakTempC = cachedHardware.hotspotTemp || cachedHardware.gpuTemp || 0;
    let peakPowerW = cachedHardware.boardPower || 0;
    let peakClkMHz = cachedHardware.gfxClk || 0;
    let peakHostMb = 0;

    const samplePeaks = () => {
      peakVramGb = Math.max(peakVramGb, cachedHardware.vramUsedGb || 0);
      peakSpillGb = Math.max(peakSpillGb, cachedHardware.sharedGb || 0);
      peakUtil = Math.max(peakUtil, cachedHardware.gpuUtil || 0);
      peakTempC = Math.max(peakTempC, cachedHardware.hotspotTemp || cachedHardware.gpuTemp || 0);
      peakPowerW = Math.max(peakPowerW, cachedHardware.boardPower || 0);
      peakClkMHz = Math.max(peakClkMHz, cachedHardware.gfxClk || 0);
      const llamaProc = (cachedHardware.processes || []).find((p) =>
        /llama|v41|strata|n22/i.test(String(p.name || ""))
      );
      if (llamaProc) {
        peakHostMb = Math.max(peakHostMb, llamaProc.hostMB || 0);
      }
    };

    const t0 = performance.now();
    const initialTickAt = cachedHardware.updatedAt;
    let firstTokenAt = null;
    let nGen = 0;
    const tokenTimes = [];
    let finalTimings = null;
    let promptTokens = 0;

    const reqBody = {
      model: modelId,
      messages: [
        { role: "system", content: "You are a concise technical assistant." },
        { role: "user", content: prompt }
      ],
      max_tokens: maxTokens,
      temperature: 0.2,
      seed: 6700,
      stream: true
    };

    // llama.cpp extensions stay on for the existing engines; the 6700XT.cpp server gets plain OpenAI SSE.
    if (engine !== CPP_ENGINE) {
      reqBody.stream_options = { include_usage: true };
      reqBody.timings_per_token = true;
    }

    const res = await fetch(`${targetBaseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(reqBody),
      signal: abortCtrl.signal
    });

    if (!res.ok) {
      const errTxt = await res.text();
      throw new Error(`Server returned HTTP ${res.status}: ${errTxt.slice(0, 300)}`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let sseBuf = "";

    const computeRates = (now) => {
      const elapsedGenSec = firstTokenAt ? Math.max(0.05, (now - firstTokenAt) / 1000) : 0.05;
      const tg = nGen > 1 ? (nGen - 1) / elapsedGenSec : nGen / elapsedGenSec;
      const winStart = now - 3000;
      const recent = tokenTimes.filter((ts) => ts >= winStart);
      let tg3s = tg;
      if (recent.length >= 2) {
        const span = Math.max(0.05, (now - recent[0]) / 1000);
        tg3s = (recent.length - 1) / span;
      }
      return { tg, tg3s };
    };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      sseBuf += decoder.decode(value, { stream: true });
      const lines = sseBuf.split(/\r?\n/);
      sseBuf = lines.pop();

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === "[DONE]") continue;

        let chunk;
        try { chunk = JSON.parse(payload); } catch { continue; }

        if (chunk.timings) finalTimings = chunk.timings;
        if (chunk.usage?.prompt_tokens) promptTokens = chunk.usage.prompt_tokens;

        const delta = chunk.choices?.[0]?.delta;
        const hasToken = delta && (typeof delta.content === "string" || typeof delta.reasoning_content === "string");
        if (hasToken) {
          const now = performance.now();
          if (firstTokenAt === null) {
            firstTokenAt = now;
            if (loadSec === 0 && loadState === "cold") {
              loadSec = Number(Math.max(0.1, (firstTokenAt - t0) / 1000).toFixed(2));
            }
          }
          nGen += 1;
          tokenTimes.push(now);
          samplePeaks();

          if (nGen % 16 === 0) {
            const { tg, tg3s } = computeRates(now);
            appendLog(
              `[${nowStamp()}] I slot print_timing: id 0 | task ${taskId} | n_gen = ${nGen} | tg = ${tg.toFixed(2)} t/s, tg_3s = ${tg3s.toFixed(2)} t/s`,
              "main"
            );
            broadcastSSE("bench_progress", {
              modelId,
              modelName,
              engine,
              nGen,
              tg: Number(tg.toFixed(2)),
              tg3s: Number(tg3s.toFixed(2)),
              vramUsedGb: cachedHardware.vramUsedGb
            });
          }
        }
      }
    }

    // Ensure at least one telemetry.ps1 tick landed during/after the run so fast runs capture real VRAM & power
    const tickWaitEnd = Date.now() + 1500;
    while (cachedHardware.updatedAt === initialTickAt && Date.now() < tickWaitEnd) {
      await new Promise((r) => setTimeout(r, 150));
    }
    samplePeaks();
    const endNow = performance.now();
    const { tg: wallTg, tg3s: wallTg3s } = computeRates(endNow);
    const ttft = firstTokenAt ? Math.round(firstTokenAt - t0) : Math.round(endNow - t0);
    const finalTg = finalTimings?.predicted_per_second
      ? Number(finalTimings.predicted_per_second.toFixed(1))
      : Number(wallTg.toFixed(1));
    const finalPp = finalTimings?.prompt_per_second
      ? Math.round(finalTimings.prompt_per_second)
      : (promptTokens && firstTokenAt ? Math.round((promptTokens * 1000) / Math.max(1, firstTokenAt - t0)) : 0);

    appendLog(
      `[${nowStamp()}] I slot print_timing: id 0 | task ${taskId} | n_gen = ${nGen} | tg = ${finalTg.toFixed(2)} t/s, tg_3s = ${wallTg3s.toFixed(2)} t/s (done)`,
      "bright"
    );

    const vramPeak = Number(Math.min(12.0, Math.max(peakVramGb, cachedHardware.vramUsedGb || 0.6)).toFixed(1));
    const osGb = idleOsVramGb;
    const fileSizeGb = selectedModel?.sizeGb || 0;
    let weightsGb = 0;
    let kvGb = 0.2;
    if (fileSizeGb > 0 && fileSizeGb <= Math.max(0, vramPeak - osGb)) {
      weightsGb = Number(fileSizeGb.toFixed(1));
      kvGb = Number(Math.max(0.1, vramPeak - osGb - weightsGb).toFixed(2));
    } else {
      kvGb = 0.4;
      weightsGb = Number(Math.max(0, vramPeak - osGb - kvGb).toFixed(1));
    }

    const ramSpill = Number(Math.max(0, peakSpillGb).toFixed(1));
    const runNote = (ramSpill > 0
      ? `Live run (${nGen} tok) with +${ramSpill.toFixed(1)} GiB shared RAM spillover`
      : `Live run (${nGen} tok) inside 12.0 GiB GDDR6`) +
      (engine === CPP_ENGINE ? " · n22_serve external server; VRAM split estimated from live telemetry" : "");
    const newRun = normalizeRun({
      id: `run-${Date.now()}`,
      model: modelName,
      engine,
      quant,
      ctx,
      pp: finalPp,
      tg: finalTg,
      ttft,
      loadSec,
      loadState,
      weightsGb,
      kvGb,
      vramPeak,
      ramSpill,
      gpuUtil: Math.round(peakUtil),
      tempC: Math.round(peakTempC),
      powerW: Math.round(peakPowerW),
      clkMHz: Math.round(peakClkMHz),
      hostMb: Math.round(peakHostMb),
      quality: "----",
      note: runNote,
      timestamp: new Date().toISOString()
    });

    runs.unshift(newRun);
    saveRunsToDisk();
    broadcastSSE("bench_complete", { run: newRun });
    broadcastSSE("runs_updated", { runs });
    await probeRouter();
    return newRun;
  } finally {
    activeBench = null;
  }
}

const PI_MODELS_FILE = path.join(os.homedir(), ".pi", "agent", "models.json");
const PI_SESSION_FILE = path.join(DATA_DIR, "pi_dashboard_session.jsonl");

function getPiModelContextMap() {
  const map = new Map();
  try {
    const raw = fs.readFileSync(PI_MODELS_FILE, "utf8");
    const parsed = JSON.parse(raw);
    for (const prov of Object.values(parsed?.providers || {})) {
      for (const m of prov?.models || []) {
        if (m?.id && Number(m.contextWindow) > 0) {
          map.set(String(m.id), Number(m.contextWindow));
        }
      }
    }
  } catch {}
  return map;
}

function getPiRegisteredModelIds() {
  try {
    const raw = fs.readFileSync(PI_MODELS_FILE, "utf8");
    const parsed = JSON.parse(raw);
    const list = parsed?.providers?.local?.models;
    if (Array.isArray(list)) {
      return new Set(list.map((m) => String(m.id)));
    }
  } catch {}
  return null;
}

function readPiSessionUsage() {
  const ctxMap = getPiModelContextMap();
  let turns = 0;
  let usedTokens = 0;
  let model = null;

  try {
    if (fs.existsSync(PI_SESSION_FILE)) {
      const lines = fs.readFileSync(PI_SESSION_FILE, "utf8").split(/\r?\n/);
      for (const line of lines) {
        const t = line.trim();
        if (!t) continue;
        let obj;
        try { obj = JSON.parse(t); } catch { continue; }
        if (obj.type === "message" && obj.message) {
          if (obj.message.role === "user") turns += 1;
          if (obj.message.role === "assistant") {
            if (obj.message.model) model = String(obj.message.model);
            const u = obj.message.usage;
            if (u) {
              usedTokens =
                Number(u.totalTokens) ||
                (Number(u.input || 0) + Number(u.output || 0) + Number(u.cacheRead || 0) + Number(u.cacheWrite || 0));
            }
          }
        }
      }
    }
  } catch {}

  const contextWindow = (model && ctxMap.get(model)) || ctxMap.get("Qwen3-8B-Q4_K_M") || 32768;
  const pct = contextWindow > 0 ? Number(Math.min(100, (usedTokens / contextWindow) * 100).toFixed(1)) : 0;
  return {
    active: fs.existsSync(PI_SESSION_FILE) && turns > 0,
    turns,
    usedTokens,
    contextWindow,
    pct,
    model
  };
}

// Pi Agent 1.5.2 integration
async function askPiAgent({ prompt, modelId, selectedRunId }) {
  const st = await probeRouter();
  if (!st.online) {
    throw new Error("llama.cpp router on port 9931 is offline. Start the router first (click ROUTER:OFF or run /router).");
  }

  const models = scanModels();
  const registered = getPiRegisteredModelIds();
  const isRegistered = (id) => Boolean(id && (!registered || registered.has(id)));
  const loadedNonR1 = st.loadedModelIds.find(
    (id) => isRegistered(id) && id !== "DeepSeek-R1-Distill-Qwen-7B-Q4_K_M"
  );

  const pickModel =
    (isRegistered(modelId) ? modelId : null) ||
    loadedNonR1 ||
    (models.some((m) => m.id === "Qwen3-8B-Q4_K_M") ? "Qwen3-8B-Q4_K_M" : null) ||
    models.find((m) => isRegistered(m.id))?.id ||
    models[0]?.id;

  if (!pickModel) {
    throw new Error("No GGUF models found in C:\\models for Pi Agent.");
  }

  const selectedRun = runs.find((r) => r.id === selectedRunId) || runs[0] || null;
  const runLine = selectedRun
    ? `${selectedRun.model} (${selectedRun.engine}, ${selectedRun.quant}, ctx=${selectedRun.ctx}): tg=${selectedRun.tg} t/s, pp=${selectedRun.pp} t/s, vram=${selectedRun.vramPeak} GiB, spill=${selectedRun.ramSpill} GiB`
    : "none";

  const contextText = [
    "You are Pi Agent 1.5.2 on SANDBOX (Windows 11, RX 6700 XT 12GB, Ryzen 5 5600).",
    "Small-LLM Tool Rules: When asked to check the system, files, or run commands, call your powershell or read tool directly — never print raw tool JSON as text and never ask the user to run it for you. Keep each command simple and single-purpose. Answer plainly in 2-5 sentences unless asked for more.",
    `Live GPU: util=${cachedHardware.gpuUtil}%, vram=${cachedHardware.vramUsedGb.toFixed(2)}/12.0 GiB, spill=${cachedHardware.sharedGb.toFixed(2)} GiB, hotspot=${cachedHardware.hotspotTemp}C, power=${cachedHardware.boardPower}W, router=${st.loadedModelIds.join(", ") || "idle"}`,
    `Selected Run: ${runLine}`
  ].join("\n");

  const tmpFile = path.join(os.tmpdir(), `rx6700xt_pi_ctx_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.txt`);
  fs.writeFileSync(tmpFile, contextText, "utf8");

  const t0 = performance.now();
  appendLog(`[${nowStamp()}] I pi-agent: invoking ${pickModel} (tools=ON)`, "dim");
  try {
    const useLauncher = fs.existsSync(PI_LAUNCHER);
    const cmd = useLauncher ? "node" : "powershell";
    const baseArgs = useLauncher
      ? [PI_LAUNCHER]
      : ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", PI_PS1];
    const piArgs = [
      ...baseArgs,
      "-p",
      "--mode", "text",
      "--session", PI_SESSION_FILE,
      "--thinking", "off",
      "--provider", "local",
      "--model", pickModel,
      "--append-system-prompt", tmpFile,
      "--",
      prompt
    ];

    const result = await new Promise((resolve, reject) => {
      const child = spawn(cmd, piArgs, {
        cwd: __dirname,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"]
      });

      let stdout = "";
      let stderr = "";
      const timer = setTimeout(() => {
        try { child.kill(); } catch {}
        reject(new Error("Pi Agent timed out after 120s"));
      }, 120000);

      child.stdout.on("data", (d) => { stdout += d.toString("utf8"); });
      child.stderr.on("data", (d) => { stderr += d.toString("utf8"); });
      child.on("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (code !== 0) {
          reject(new Error((stderr || stdout || `Pi exited with code ${code}`).trim()));
        } else {
          resolve(stdout.trim());
        }
      });
    });

    const durationMs = Math.round(performance.now() - t0);
    const session = readPiSessionUsage();
    appendLog(`[${nowStamp()}] I pi-agent: ${pickModel} replied in ${(durationMs / 1000).toFixed(1)}s (${session.usedTokens}/${session.contextWindow} tok)`, "main");
    broadcastSSE("pi_session", session);
    await probeRouter();
    return { ok: true, reply: result, model: pickModel, durationMs, session };
  } finally {
    try { fs.unlinkSync(tmpFile); } catch {}
  }
}

// HTTP server
function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 5 * 1024 * 1024) {
        reject(new Error("Request body too large"));
      }
    });
    req.on("end", () => {
      if (!raw.trim()) return resolve({});
      try { resolve(JSON.parse(raw)); } catch { reject(new Error("Invalid JSON body")); }
    });
    req.on("error", reject);
  });
}

function sendJson(res, data, status = 200) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}

function serveFile(res, filePath, contentType) {
  fs.readFile(filePath, (err, content) => {
    if (err) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not Found");
      return;
    }
    res.writeHead(200, { "Content-Type": contentType });
    res.end(content);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || "127.0.0.1"}`);
    const pathname = url.pathname;
    const method = req.method;

    if (pathname === "/api/stream" && method === "GET") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-transform",
        "Connection": "keep-alive"
      });
      sseClients.add(res);
      const initPayload = {
        hardware: cachedHardware,
        gpuHistory,
        vramHistory,
        router: routerState,
        models: scanModels(),
        logs: logBuffer.slice(-60),
        runs,
        piSession: readPiSessionUsage(),
        cpp: cppState,
        activeBench: activeBench ? { modelId: activeBench.modelId, engine: activeBench.engine } : null
      };
      res.write(`event: init\ndata: ${JSON.stringify(initPayload)}\n\n`);
      req.on("close", () => sseClients.delete(res));
      return;
    }

    if (pathname === "/api/status" && method === "GET") {
      await probeRouter();
      return sendJson(res, {
        hardware: cachedHardware,
        router: routerState,
        cpp: cppState,
        piSession: readPiSessionUsage(),
        activeBench: activeBench ? { modelId: activeBench.modelId, modelName: activeBench.modelName, engine: activeBench.engine } : null,
        runCount: runs.length
      });
    }

    if (pathname === "/api/cpp/status" && method === "GET") {
      const cpp = await probeCppEngine();
      return sendJson(res, cpp);
    }

    if (pathname === "/api/cpp/start" && method === "POST") {
      const body = await readJsonBody(req);
      const result = await startCppEngine(body || {});
      return sendJson(res, result);
    }

    if (pathname === "/api/cpp/stop" && method === "POST") {
      const result = await stopCppEngine();
      return sendJson(res, result);
    }

    if (pathname === "/api/cpp/smoke" && method === "POST") {
      const body = await readJsonBody(req);
      const result = await runCppSmokeTest(body || {});
      return sendJson(res, result);
    }

    if (pathname === "/api/models" && method === "GET") {
      await probeRouter();
      return sendJson(res, { models: scanModels(), router: routerState });
    }

    if (pathname === "/api/slots" && method === "GET") {
      const st = await probeRouter();
      if (!st.online) return sendJson(res, { online: false, slots: [] });
      if (!st.loadedModelIds.length) return sendJson(res, { online: true, slots: [] });
      try {
        const modelParam = encodeURIComponent(st.loadedModelIds[0]);
        const r = await fetchJsonWithTimeout(`${st.url}/slots?model=${modelParam}`, {}, 1500);
        return sendJson(res, { online: true, model: st.loadedModelIds[0], slots: r.data ?? [] });
      } catch {
        return sendJson(res, { online: true, slots: [] });
      }
    }

    if (pathname === "/api/metrics" && method === "GET") {
      const st = await probeRouter();
      if (!st.online) {
        res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
        return res.end("# router offline\n");
      }
      try {
        const r = await fetchJsonWithTimeout(`${st.url}/metrics`, {}, 1500);
        res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
        return res.end(r.text || "");
      } catch {
        res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
        return res.end("# metrics unavailable\n");
      }
    }

    if (pathname === "/api/router/start" && method === "POST") {
      const result = await startRouter();
      return sendJson(res, result);
    }

    if (pathname === "/api/router/stop" && method === "POST") {
      return sendJson(res, stopRouter());
    }

    if (pathname === "/api/vram/unload" && method === "POST") {
      const unloaded = await unloadAllModels();
      return sendJson(res, { ok: true, unloaded, hardware: cachedHardware });
    }

    if (pathname === "/api/bench/run" && method === "POST") {
      const body = await readJsonBody(req);
      const run = await runBenchmark(body);
      return sendJson(res, { ok: true, run });
    }

    if (pathname === "/api/bench/abort" && method === "POST") {
      if (!activeBench) return sendJson(res, { ok: false, error: "No active benchmark" }, 404);
      activeBench.abortCtrl.abort();
      appendLog(`[${nowStamp()}] W benchmark aborted by operator`, "amber");
      return sendJson(res, { ok: true });
    }

    if (pathname === "/api/runs" && method === "GET") {
      return sendJson(res, runs);
    }

    if (pathname === "/api/log" && method === "POST") {
      const body = await readJsonBody(req);
      if (body.line) appendLog(String(body.line), String(body.tone || "main"));
      return sendJson(res, { ok: true });
    }

    if (pathname === "/api/runs/import" && method === "POST") {
      const body = await readJsonBody(req);
      const arr = Array.isArray(body) ? body : body.runs;
      if (!Array.isArray(arr)) {
        return sendJson(res, { ok: false, error: "Expected a JSON array of benchmark runs" }, 400);
      }
      runs = arr.map((item, i) => normalizeRun(item, i));
      saveRunsToDisk();
      broadcastSSE("runs_updated", { runs });
      return sendJson(res, { ok: true, count: runs.length, runs });
    }

    if (pathname === "/api/runs/clear" && method === "POST") {
      runs = [];
      saveRunsToDisk();
      broadcastSSE("runs_updated", { runs });
      return sendJson(res, { ok: true });
    }

    if (pathname.startsWith("/api/runs/") && method === "PATCH") {
      const id = decodeURIComponent(pathname.slice("/api/runs/".length));
      const run = runs.find((r) => r.id === id);
      if (!run) return sendJson(res, { ok: false, error: "Run not found" }, 404);
      const body = await readJsonBody(req);
      if (body.quality !== undefined) run.quality = normalizeQuality(body.quality);
      if (body.note !== undefined) run.note = String(body.note);
      saveRunsToDisk();
      broadcastSSE("runs_updated", { runs });
      return sendJson(res, { ok: true, run });
    }

    if (pathname.startsWith("/api/runs/") && method === "DELETE") {
      const id = decodeURIComponent(pathname.slice("/api/runs/".length));
      const before = runs.length;
      runs = runs.filter((r) => r.id !== id);
      if (runs.length === before) return sendJson(res, { ok: false, error: "Run not found" }, 404);
      saveRunsToDisk();
      broadcastSSE("runs_updated", { runs });
      return sendJson(res, { ok: true });
    }

    if (pathname === "/api/pi/session" && method === "GET") {
      return sendJson(res, readPiSessionUsage());
    }

    if (pathname === "/api/pi/reset" && method === "POST") {
      try {
        if (fs.existsSync(PI_SESSION_FILE)) fs.unlinkSync(PI_SESSION_FILE);
      } catch {}
      const session = readPiSessionUsage();
      broadcastSSE("pi_session", session);
      appendLog(`[${nowStamp()}] I pi-agent: session reset (0 tokens)`, "dim");
      return sendJson(res, { ok: true, session });
    }

    if (pathname === "/api/pi/ask" && method === "POST") {
      const body = await readJsonBody(req);
      if (!body.prompt || !String(body.prompt).trim()) {
        return sendJson(res, { ok: false, error: "Prompt is required" }, 400);
      }
      const result = await askPiAgent(body);
      return sendJson(res, result);
    }

    if ((pathname === "/" || pathname === "/neckbeard" || pathname === "/neckbeard.html") && method === "GET") {
      return serveFile(res, path.join(PUBLIC_DIR, "neckbeard.html"), "text/html; charset=utf-8");
    }

    if ((pathname === "/troglodyte" || pathname === "/troglodyte.html") && method === "GET") {
      return serveFile(res, path.join(PUBLIC_DIR, "troglodyte.html"), "text/html; charset=utf-8");
    }

    if (pathname === "/logo_6700xt.jpg" && method === "GET") {
      return serveFile(res, path.join(PUBLIC_DIR, "logo_6700xt.jpg"), "image/jpeg");
    }

    if (pathname === "/rx6700xt_llm_bench.json" && method === "GET") {
      return serveFile(res, RUNS_FILE, "application/json; charset=utf-8");
    }

    res.writeHead(404, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: false, error: "Not Found" }));
  } catch (err) {
    const status = err.statusCode || 500;
    sendJson(res, { ok: false, error: err.message || "Internal server error" }, status);
  }
});

server.listen(PORT, "0.0.0.0", () => {
  appendLog(`[${nowStamp()}] I bridge listening on http://127.0.0.1:${PORT} (/neckbeard, /troglodyte)`, "bright");
  console.log(`RX 6700 XT Benchmark Dashboard listening on http://127.0.0.1:${PORT}`);
  console.log(`  NeckBeard : http://127.0.0.1:${PORT}/neckbeard`);
  console.log(`  Troglodyte: http://127.0.0.1:${PORT}/troglodyte`);
});
