![RX 6700 XT Benchmark Dashboard](assets/bench_dashboard_banner.png)

# RX 6700 XT Benchmark Dashboard (Troglodyte Matrix + NeckBeard)

**A live 4 Hz Windows 11 GPU oscilloscope, benchmark runner, and local AI cockpit built specifically for the AMD Radeon RX 6700 XT (`gfx1031`).**

Most GPU benchmark scripts dump flat numbers after a run finishes—leaving you guessing whether your card hit a thermal wall, quietly spilled out of `12 GB` VRAM into slow system RAM, or was slowed down by another app. This dashboard streams **4 updates per second** straight from AMD's native Windows driver (`ADL2`) and Windows `WDDM` memory counters into your browser, pairs them with one-click **`llama.cpp`** and **`6700XT.cpp`** benchmark runs, and includes a live **`pi`** coding agent console.

Zero third-party monitoring tools (no MSI Afterburner, HWiNFO, or Python GPU wrappers) needed.

---

## Plain-English Tour (What You Get)

- **Two Browser Cockpits, One Shared Scoreboard:**
  - **Troglodyte Matrix (`/troglodyte`):** Visual card-and-chart cockpit with **8 live rolling sensor graphs** (GPU Core load, VRAM Bus load, Board/Core Power, Hot Spot/Edge Temp, GDDR6 Clock, Dedicated vs. Shared VRAM, NVMe SSD I/O, and System DDR4 RAM), a 12 GB VRAM budget bar, speed comparison charts, and a live `pi` terminal.
  - **NeckBeard Terminal (`/neckbeard`):** Full-screen `nvtop`/`tmux`-style keyboard cockpit (`F2`–`F10` shortcuts), stepped GPU/VRAM timeline, live GPU process table, and embedded `pi` console.
- **VRAM Guard (Clean Apples-to-Apples Runs):** Automatically unloads any model sitting in VRAM before starting a cold benchmark so leftover memory doesn't skew your numbers.
- **Native Windows 4 Hz Telemetry ([`telemetry.ps1`](telemetry.ps1)):** Reads AMD's `atiadlxx.dll` directly for clocks, temps, fans, and wattage, paired with compiled C# Windows performance counters for Dedicated vs. Shared GPU memory and NVMe disk speed.
- **Optional `6700XT.cpp` (`n22_serve`) Control:** Start, stop, monitor, and run a 32-token **First Light** smoke check against [`6700XT.cpp`](https://github.com/6700xtdude-gif/6700XT.cpp) on port `8199` right from the header—or leave it off and stick to `llama.cpp`.

---

## Quick Start (Windows 11)

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\start_dashboard.ps1
```

Then open either view in your browser:
- **Troglodyte Matrix (Visual Graphs):** `http://127.0.0.1:6700/troglodyte`
- **NeckBeard Terminal (Keyboard / Terminal):** `http://127.0.0.1:6700/neckbeard`
- **Shared JSON Feed:** `http://127.0.0.1:6700/rx6700xt_llm_bench.json`

All benchmark runs and ratings are saved locally in [`data/rx6700xt_llm_bench.json`](data/rx6700xt_llm_bench.json).

---

## Using the Optional `6700XT.cpp` (`n22_serve`) Engine Target

If you also run **`6700XT.cpp`** (`n22_serve.exe` on `http://127.0.0.1:8199`), the dashboard detects it automatically. `llama.cpp` remains the default; when nothing is listening on `:8199`, the badge simply reads offline.

### Running Benchmarks Against `6700XT.cpp`
- Pick **`6700XT.cpp · n22_serve`** in the Engine dropdown (Zone 1), or press `F4` in NeckBeard.
- The bridge polls `/health` (`busy`, `model`, `engine`) and `/v1/models` every `5 s`. If `busy: true`, the badge turns amber and refuses to start a second overlapping benchmark.
- `Run Test` times `/v1/chat/completions` SSE streaming with standard OpenAI fields and records `tg`, `tg_3s`, time-to-first-token (`TTFT`), and peak VRAM/wattage from the same 4 Hz sensor feed, tagged `engine: "6700XT.cpp"`.

### Starting & Stopping `n22_serve.exe` (`/api/cpp/start`, `/api/cpp/stop`)
- `POST /api/cpp/start` spawns `...\Taylormade\build\n22_serve.exe` with its working directory set so `tokenizer/` resolves, defaulting to:
  ```text
  8199 --graph --store-dir D:\taylormade_m4\store_d1
       --spec specs\qwen38_flash_next.model_spec.json
       --ple D:\taylormade_m4\store\ple.pler
       --max-tokens 128 --max-seq 512
  ```
  Pass `{"maxLayers": 48}` to add `--max-layers 48` (integer `1–200`; invalid values return HTTP `400`).
- Live stdout/stderr streams into the Engine Server Log over SSE, and `POST /api/cpp/stop` only stops processes launched by the dashboard—externally started servers are left untouched.
- All paths and defaults are environment-overridable: `CPP6700XT_EXE`, `_CWD`, `_STORE_DIR`, `_SPEC`, `_PLE`, `_MAX_TOKENS`, `_MAX_SEQ`, `_START_TIMEOUT_MS`, plus `CPP6700XT_URL`, `_PORT`, and `_PROBE_MS`.
- **UI Controls:** `Start n22` / `Stop n22` buttons + optional `layers` input in Troglodyte, or `/n22` and `/smoke` (`/firstlight`) commands inside the NeckBeard console.

### Status Badges
| Troglodyte Pill | NeckBeard Badge | Meaning |
| :--- | :--- | :--- |
| `6700XT.cpp: Offline (:8199)` | `N22:OFF [click to start]` | Nothing listening; click starts a managed exe |
| `6700XT.cpp Online · model` | `N22:ON:model` | Healthy and idle (`busy: false`) |
| `6700XT.cpp: Busy` | `N22:BUSY` | `/health` reports `busy: true` (generation active) |
| `6700XT.cpp Online · model` *(managed pid)* | `N22:ON:model [stop]` | Dashboard-managed process; click stops it |

### First Light Smoke Test
Click **First Light** in Troglodyte, `[FIRST LIGHT]` in NeckBeard, or call `POST /api/cpp/smoke` to send one quick 32-token greedy prompt (`temperature: 0`, `stream: true`) to `:8199` and watch live `TTFT` and `tok/s` stream into the log. It is strictly a liveness check—it leaves `data/rx6700xt_llm_bench.json` untouched and returns `409` if a benchmark is already running.

---

## Architecture Under the Hood

- **[`telemetry.ps1`](telemetry.ps1):** `4 Hz` (`250 ms`) native Windows reader calling AMD ADL2 (`atiadlxx.dll`) for GPU/Memory clocks, edge/hotspot temp, fan RPM, board/core power, and GPU/VRAM controller load, plus a compiled C# `WddmReader` holding persistent `PerformanceCounter` handles for `GPU Adapter Memory` (`Dedicated` / `Shared`), `PhysicalDisk`, and `GPU Process Memory`.
- **[`server.js`](server.js):** Zero-dependency Node.js HTTP + SSE bridge (`PORT=6700` by default):
  - Auto-detects `llama.cpp` router on `http://10.10.10.1:9931` or `http://127.0.0.1:9931`, and can launch/stop `C:\llama.cpp\llama.exe serve` (`--models-dir C:\models --models-max 1 --metrics --slots --seed 6700`).
  - Runs **VRAM Guard** (`/models/unload` before cold runs), streams live `slot print_timing` (`tg` and `tg_3s`) over SSE `/api/stream`, and saves runs to `data/rx6700xt_llm_bench.json`.
  - Hosts a persistent `pi` Agent 1.5.2 session (`--session data/pi_dashboard_session.jsonl`) with tool execution and live `SESSION CTX` token tracking.

---

## HTTP & SSE Endpoints

| Endpoint | Method | Purpose |
| :--- | :--- | :--- |
| `/` or `/neckbeard` | `GET` | NeckBeard Matrix terminal UI |
| `/troglodyte` | `GET` | Troglodyte Matrix card + 4 Hz oscilloscope UI |
| `/logo_6700xt.jpg` | `GET` | Dashboard header logo asset |
| `/rx6700xt_llm_bench.json` | `GET` | Raw shared benchmark runs JSON |
| `/api/stream` | `GET` | SSE live telemetry, logs, progress, `pi` session, and run sync |
| `/api/status` | `GET` | Hardware telemetry, router status, `pi` session usage, active run |
| `/api/models` | `GET` | GGUF files in `C:\models` + router load status |
| `/api/cpp/status` | `GET` | `6700XT.cpp` (`n22_serve.exe`) health, served model IDs, managed PID |
| `/api/cpp/start`, `/api/cpp/stop` | `POST` | Start or stop a managed `n22_serve.exe` (optional `{"maxLayers": N}`) |
| `/api/cpp/smoke` | `POST` | First Light 32-token liveness check (leaves benchmark store untouched) |
| `/api/slots`, `/api/metrics` | `GET` | Proxied `llama.cpp` router `/slots` and `/metrics` |
| `/api/router/start`, `/api/router/stop` | `POST` | Start or stop managed `llama.exe serve` router |
| `/api/vram/unload` | `POST` | Unload active router model(s) |
| `/api/bench/run`, `/api/bench/abort` | `POST` | Start or abort a benchmark run |
| `/api/runs`, `/api/runs/:id` | `GET`, `PATCH`, `DELETE` | Read, rate/annotate, or delete runs |
| `/api/runs/import`, `/api/runs/clear` | `POST` | Import JSON array or clear runs |
| `/api/log` | `POST` | Append external engine log line to SSE stream |
| `/api/pi/ask`, `/api/pi/session`, `/api/pi/reset` | `POST`, `GET`, `POST` | Query `pi` Agent, inspect context usage, or reset session |

---

## The RX 6700 XT Local AI Suite

- **[6700xt-knowledge](https://github.com/6700xtdude-gif/6700xt-knowledge)** — The front-door field manual for running local LLMs on an RX 6700 XT on Windows 11
- **[Inkling-6700XT](https://github.com/6700xtdude-gif/Inkling-6700XT)** — Running Thinking Machines Lab's 26.5B looped MoE at 32K context (`14–19.4 tok/s`) on standard `llama.cpp`
- **[6700XT-Afterburner](https://github.com/6700xtdude-gif/6700XT-Afterburner)** — Speculative decoding up to `95.3 tok/s` (`+32.5%`) & Infinity Cache negative results
- **[rx6700xt-bench-dashboard](https://github.com/6700xtdude-gif/rx6700xt-bench-dashboard)** — Live 4 Hz Windows GPU oscilloscope & benchmark cockpit *(this repo)*
- **[6700XT.cpp](https://github.com/6700xtdude-gif/6700XT.cpp)** — Custom C++20 + DirectX 12 + AVX2 engine for 360 GB-class MoEs

---

*Built with AI-assisted coding and verified for native Windows 11 RX 6700 XT (`gfx1031`) local LLM benchmarking.*
