# RX 6700 XT Benchmark Dashboard (Troglodyte Matrix + NeckBeard)

Local Node.js bridge + native Windows AMD RX 6700 XT (`gfx1031`) 4 Hz telemetry serving both UI styles from a single shared benchmark store (`data/rx6700xt_llm_bench.json`).

## Quick Start

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\start_dashboard.ps1
```

- **Troglodyte Matrix:** `http://127.0.0.1:6700/troglodyte`
- **NeckBeard Terminal:** `http://127.0.0.1:6700/neckbeard`
- **Shared JSON Feed:** `http://127.0.0.1:6700/rx6700xt_llm_bench.json`

Optional second engine target: when `6700XT.cpp`'s OpenAI-compatible server (`n22_serve.exe`, `http://127.0.0.1:8199`) is running, it shows up as an engine option and a live `N22:` / `6700XT.cpp:` badge. The dashboard can also start and stop it itself (`Start n22` / `Stop n22`, or the `N22:OFF` badge in NeckBeard). Nothing changes when it is off.

## UI Styles

- **Troglodyte Matrix (`/troglodyte`):** Matrix phosphor-green reskin (`#030804` / `#050d06` panes, `JetBrains Mono`, sharp corners) over Troglodyte's dropdown and card workflow:
  - **Zone 1:** Model/Quant/Context/Engine selectors, **VRAM Guard** auto-unload toggle, and `Run Test`. Engine list includes the optional **`6700XT.cpp`** target (`n22_serve.exe` on `http://127.0.0.1:8199`) next to the llama.cpp, Strata, and PROMETHEVS engines; a header pill reports its live `/health` state.
  - **Zone 4A + Zone 2B beside Zone 4B:** Live **Engine Server Log** stacked over the stationary **Run Speed Snapshot** (`tg`, `pp`, `TTFT`, `Load`), paired beside an interactive **Pi Agent 1.5.2 Terminal** with tools enabled, persistent multi-turn session (`data/pi_dashboard_session.jsonl`), and a live `SESSION CTX` token bar.
  - **8-Graph Live Sensors (4×2 Grid):** 4 Hz Windows Task Manager-style rolling `<canvas>` graphs with non-linear dense-history compression (`1m | 3m | 10m` selectable presets + amber `PK` peak ceilings) covering GPU Core (40 CUs), VRAM Bus Load, Board/Core Power, Hot Spot/Edge Temp, GDDR6 Clock, Dedicated vs. Dynamic VRAM, NVMe SSD I/O, and System DDR4 RAM.
  - **Zone 2A & Zone 3:** 12 GB VRAM budget breakdown bar, Chart.js `tg` / `pp` throughput comparison chart, and sortable/filterable benchmark runs log with Pass/Fail toggles, notes modal, and CSV/JSON import/export.
- **NeckBeard Terminal (`/neckbeard`):** Single-page Matrix `nvtop`/`tmux` terminal with `F2`–`F10` keyboard/click strip, stepped GPU%/VRAM% timeline, active GPU process table (highlighting `n22_serve.exe` alongside llama/Strata/PROMETHEVS processes), and embedded Pi Agent console. The top bar carries `ROUTER:` and `N22:` status badges.

## Architecture

- **`telemetry.ps1`**: 4 Hz (`250 ms`) native Windows hardware reader using AMD ADL2 (`atiadlxx.dll`) for GPU/Memory clocks, edge/junction temperature, fan RPM, board/core power, and GPU/memory-controller utilization, paired with a compiled C# `WddmReader` holding persistent `PerformanceCounter` handles for `GPU Adapter Memory` (`Dedicated Usage` / `Shared Usage`), `PhysicalDisk` (`Read`/`Write MB/s`), and `GPU Process Memory` (zero third-party tools required).
- **`server.js`**: Zero-dependency Node.js HTTP + SSE bridge (`PORT=6700` by default):
  - Auto-detects `llama.cpp` router on `http://10.10.10.1:9931` or `http://127.0.0.1:9931`, and can launch/stop `C:\llama.cpp\llama.exe serve` (`--models-dir C:\models --models-max 1 --metrics --slots --seed 6700`).
  - Enforces sequential **VRAM Guard** (`/models/unload` before cold runs), streams live `slot print_timing` (`tg` and `tg_3s`) over SSE `/api/stream`, and persists runs to `data/rx6700xt_llm_bench.json`.
  - Runs Pi Agent 1.5.2 in a persistent multi-turn session (`--session data/pi_dashboard_session.jsonl`) with tools enabled and live `SESSION CTX` token tracking.
  - **Managed `n22_serve`:** `POST /api/cpp/start` launches `...\Taylormade\build\n22_serve.exe 8199 --graph --store-dir D:\taylormade_m4\store_d1 --spec specs\qwen38_flash_next.model_spec.json --ple D:\taylormade_m4\store\ple.pler --max-tokens 128 --max-seq 512`, with cwd `...\Taylormade` so `tokenizer/` resolves. Send `{"maxLayers": N}` to add `--max-layers N`. stdout/stderr stream into the same SSE log pane; Stop only terminates a process the dashboard started, never an externally launched one. Paths and defaults are env-overridable (`CPP6700XT_EXE`, `_CWD`, `_STORE_DIR`, `_SPEC`, `_PLE`, `_MAX_TOKENS`, `_MAX_SEQ`, `_START_TIMEOUT_MS`).
  - **Optional `6700XT.cpp` engine:** probes an OpenAI-compatible `n22_serve.exe` server on `http://127.0.0.1:8199` (`CPP6700XT_URL` to override, `CPP6700XT_PROBE_MS` for the 5 s poll). It reads `/health` — including the live `busy` flag and advertised `model` / `engine` — plus `/v1/models`, times `/v1/chat/completions` SSE streaming with the same wall-clock `tg` / `tg_3s` / TTFT math, and tags runs `engine: "6700XT.cpp"`. A `busy: true` server shows as busy (amber badge) and refuses a new benchmark instead of measuring alongside another generation; older builds without a concurrent `/health` are caught by the probe-timeout fallback. The llama.cpp router, VRAM Guard, and load logic are untouched; if nothing answers on 8199 the engine is simply reported offline and the dashboard behaves exactly as before.

## Endpoints

| Endpoint | Method | Purpose |
| :--- | :--- | :--- |
| `/` or `/neckbeard` | `GET` | NeckBeard Matrix terminal UI |
| `/troglodyte` | `GET` | Troglodyte Matrix card + 4 Hz oscilloscope UI |
| `/logo_6700xt.jpg` | `GET` | Dashboard header logo asset |
| `/rx6700xt_llm_bench.json` | `GET` | Raw shared benchmark runs JSON |
| `/api/stream` | `GET` | SSE live telemetry, logs, progress, Pi session, and run sync |
| `/api/status` | `GET` | Hardware telemetry, router status, Pi session usage, active run |
| `/api/models` | `GET` | GGUF files in `C:\models` + router load status |
| `/api/cpp/status` | `GET` | 6700XT.cpp (`n22_serve.exe`) health probe: online/ready/busy, `/health` body, served model ids, managed pid |
| `/api/cpp/start`, `/api/cpp/stop` | `POST` | Start or stop a dashboard-managed `n22_serve.exe` (optional `{"maxLayers": N}` on start) |
| `/api/slots`, `/api/metrics` | `GET` | Proxied router `/slots` and `/metrics` |
| `/api/router/start`, `/api/router/stop` | `POST` | Start or stop managed `llama.exe serve` router |
| `/api/vram/unload` | `POST` | Unload active router model(s) |
| `/api/bench/run`, `/api/bench/abort` | `POST` | Start or abort a benchmark run |
| `/api/runs`, `/api/runs/:id` | `GET`, `PATCH`, `DELETE` | Read, rate/annotate, or delete runs |
| `/api/runs/import`, `/api/runs/clear` | `POST` | Import JSON array or clear runs |
| `/api/log` | `POST` | Append external engine log line to SSE stream |
| `/api/pi/ask`, `/api/pi/session`, `/api/pi/reset` | `POST`, `GET`, `POST` | Query Pi Agent 1.5.2, inspect context usage, or reset session |

---

*Built with AI-assisted coding and reviewed for RX 6700 XT (`gfx1031`) Windows 11 local LLM benchmarking.*
