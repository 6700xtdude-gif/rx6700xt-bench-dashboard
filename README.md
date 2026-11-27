# RX 6700 XT Benchmark Dashboard (Troglodyte Matrix + NeckBeard)

Local Node.js bridge + native Windows AMD RX 6700 XT (`gfx1031`) 4 Hz telemetry serving both UI styles from a single shared benchmark store (`data/rx6700xt_llm_bench.json`).

## Quick Start

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\start_dashboard.ps1
```

- **Troglodyte Matrix:** `http://127.0.0.1:6700/troglodyte`
- **NeckBeard Terminal:** `http://127.0.0.1:6700/neckbeard`
- **Shared JSON Feed:** `http://127.0.0.1:6700/rx6700xt_llm_bench.json`

## UI Styles

- **Troglodyte Matrix (`/troglodyte`):** Matrix phosphor-green reskin (`#030804` / `#050d06` panes, `JetBrains Mono`, sharp corners) over Troglodyte's dropdown and card workflow:
  - **Zone 1:** Model/Quant/Context/Engine selectors, **VRAM Guard** auto-unload toggle, and `Run Test`.
  - **Zone 4A + Zone 2B beside Zone 4B:** Live **Engine Server Log** stacked over the stationary **Run Speed Snapshot** (`tg`, `pp`, `TTFT`, `Load`), paired beside an interactive **Pi Agent 1.5.2 Terminal** with tools enabled, persistent multi-turn session (`data/pi_dashboard_session.jsonl`), and a live `SESSION CTX` token bar.
  - **8-Graph Live Sensors (4×2 Grid):** 4 Hz Windows Task Manager-style rolling `<canvas>` graphs with non-linear dense-history compression (`1m | 3m | 10m` selectable presets + amber `PK` peak ceilings) covering GPU Core (40 CUs), VRAM Bus Load, Board/Core Power, Hot Spot/Edge Temp, GDDR6 Clock, Dedicated vs. Dynamic VRAM, NVMe SSD I/O, and System DDR4 RAM.
  - **Zone 2A & Zone 3:** 12 GB VRAM budget breakdown bar, Chart.js `tg` / `pp` throughput comparison chart, and sortable/filterable benchmark runs log with Pass/Fail toggles, notes modal, and CSV/JSON import/export.
- **NeckBeard Terminal (`/neckbeard`):** Single-page Matrix `nvtop`/`tmux` terminal with `F2`–`F10` keyboard/click strip, stepped GPU%/VRAM% timeline, active GPU process table, and embedded Pi Agent console.

## Architecture

- **`telemetry.ps1`**: 4 Hz (`250 ms`) native Windows hardware reader using AMD ADL2 (`atiadlxx.dll`) for GPU/Memory clocks, edge/junction temperature, fan RPM, board/core power, and GPU/memory-controller utilization, paired with a compiled C# `WddmReader` holding persistent `PerformanceCounter` handles for `GPU Adapter Memory` (`Dedicated Usage` / `Shared Usage`), `PhysicalDisk` (`Read`/`Write MB/s`), and `GPU Process Memory` (zero third-party tools required).
- **`server.js`**: Zero-dependency Node.js HTTP + SSE bridge (`PORT=6700` by default):
  - Auto-detects `llama.cpp` router on `http://10.10.10.1:9931` or `http://127.0.0.1:9931`, and can launch/stop `C:\llama.cpp\llama.exe serve` (`--models-dir C:\models --models-max 1 --metrics --slots --seed 6700`).
  - Enforces sequential **VRAM Guard** (`/models/unload` before cold runs), streams live `slot print_timing` (`tg` and `tg_3s`) over SSE `/api/stream`, and persists runs to `data/rx6700xt_llm_bench.json`.
  - Runs Pi Agent 1.5.2 in a persistent multi-turn session (`--session data/pi_dashboard_session.jsonl`) with tools enabled and live `SESSION CTX` token tracking.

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
