# TaskFlow Observability Sandbox

A zero-API-key, dual-stack **Python (`pytest` + `opentelemetry-sdk`)** and **TypeScript (`vitest` + `@opentelemetry/sdk-trace`)** practice sandbox for the [AI & Agentic Observability for Software Testers course](https://learn.jonsalud.net/ai-agentic-observability/). All core labs and CI checks run deterministically offline using recorded OTLP/JSON fixtures and in-memory OpenTelemetry span exporters, with opt-in Docker Compose profiles for Arize Phoenix, OpenTelemetry Collector Contrib, OpenLIT, and Self-Hosted Langfuse.

## Training Setup

### Option 1: GitHub Codespaces (Recommended Zero-Install Path)

Works with a **free GitHub account; no paid cloud account or credit card required**.

1. Click **Use this template** on [`jon-salud/taskflow-observability-sandbox`](https://github.com/jon-salud/taskflow-observability-sandbox) to create your own repository.
2. Click **Code -> Codespaces -> Create codespace on main**.
3. Wait for the setup command to finish, then verify both runtimes in the integrated terminal:

```bash
python3 scripts/doctor.py
node scripts/doctor.mjs
python3 -m pytest -q
npm test
```

### Option 2: Local Setup (macOS, Linux, Windows PowerShell)

**Prerequisites:** Git, Python `>= 3.12`, Node.js `>= 22`, and optional Docker Desktop / Engine (for live Phoenix, OpenLIT, and Langfuse UI labs).

#### macOS / Linux

```bash
git clone https://github.com/<your-username>/taskflow-observability-sandbox.git
cd taskflow-observability-sandbox
python3 -m venv .venv
source .venv/bin/activate
python3 -m pip install -r requirements.txt
npm install
python3 scripts/doctor.py
node scripts/doctor.mjs
```

#### Windows PowerShell

```powershell
git clone https://github.com/<your-username>/taskflow-observability-sandbox.git
Set-Location taskflow-observability-sandbox
py -3.12 -m venv .venv
.\.venv\Scripts\Activate.ps1
py -3.12 -m pip install -r requirements.txt
npm install
py -3.12 scripts/doctor.py
node scripts/doctor.mjs
```

### Scratch-Copy Lab Workflow (`work/` vs. `fixtures/`)

Never edit files inside `fixtures/` directly; CI relies on clean protected fixtures. Copy `fixtures/` into `work/` (gitignored) when running lab edits or regression drills:

- **macOS / Linux:** `cp -R fixtures work`
- **Windows PowerShell:** `Copy-Item -Recurse -Force fixtures work`

### Optional Local Docker Profiles (Codespaces RAM Notice)

Start only the profile needed for your active lab so you stay within 2-core / 4-core Codespaces memory limits (Langfuse recommends 16 GiB RAM; use `fixtures/datasets/langfuse_regression_baseline.json` when running offline or on low-RAM hosts):

```bash
# Arize Phoenix + OTel Collector
docker compose --profile phoenix up -d

# OpenLIT + OTel Collector
docker compose --profile openlit up -d

# Self-Hosted Langfuse v4 (16 GiB RAM recommended)
docker compose --profile langfuse up -d

# Stop all running containers when finished
docker compose down
```

### Verify Fault Detection (Negative Controls)

Confirm the test suites catch real AI observability bugs by toggling one `TASKFLOW_OBS_FAULT_MODE` at a time:

- **macOS / Linux:**

```bash
TASKFLOW_OBS_FAULT_MODE=rag-low-score-hallucination python3 -m pytest py/tests/test_03_rag_debugging.py -q
TASKFLOW_OBS_FAULT_MODE=rag-low-score-hallucination npx vitest run ts/tests/03_rag_debugging.test.ts
```

- **Windows PowerShell (clear env var afterward so clean runs stay isolated):**

```powershell
$env:TASKFLOW_OBS_FAULT_MODE = "rag-low-score-hallucination"
py -3.12 -m pytest py/tests/test_03_rag_debugging.py -q
npx vitest run ts/tests/03_rag_debugging.test.ts
Remove-Item Env:TASKFLOW_OBS_FAULT_MODE -ErrorAction SilentlyContinue
```

Run all fault-detection checks across Python and TypeScript in one pass:

```bash
node scripts/verify_fault_detection.mjs
```

---

## Repository Layout

- `fixtures/` - Protected OTLP/JSON recorded traces, OpenInference/OpenLIT comparison traces, Langfuse regression & 20-item judge calibration datasets, and CI evaluation gate policies.
- `otel/` - OpenTelemetry Collector Contrib pipeline config demonstrating `redaction/genai` allowlisting and secret scrubbing.
- `py/src/taskflow_obs/` & `py/tests/` - Python OTel GenAI emitter, trace assertions, eval gates, R3 redaction/alerting modules, and `pytest` verification suites.
- `ts/src/` & `ts/tests/` - TypeScript OTel GenAI emitter (`@opentelemetry/sdk-trace` v3), trace assertions, eval gates, R3 redaction/alerting modules, and `vitest` verification suites.
- `scripts/` - `doctor.py`, `doctor.mjs`, `cli.py`, and `verify_fault_detection.mjs`.
