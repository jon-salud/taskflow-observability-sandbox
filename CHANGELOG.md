# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.0] - 2026-12-25

### Added
- Zero-API-key, dual-stack Python (`pytest` + `opentelemetry-sdk`) and TypeScript (`vitest` + `@opentelemetry/sdk-trace`) AI and agentic observability sandbox for the [AI & Agentic Observability for Software Testers course](https://learn.jonsalud.net/ai-agentic-observability/).
- Deterministic `TaskFlowObsAgent` emitting OpenTelemetry GenAI Semantic Conventions spans (`invoke_agent`, `chat`, `retrieval`, `execute_tool`, `embeddings`) and MCP `_meta.traceparent` propagation with reproducible fault modes.
- Protected `fixtures/` containing OTLP/JSON recorded trace fixtures (`healthy_chat_otlp.json`, `broken_max_tokens_otlp.json`, `broken_rag_low_score_otlp.json`, `broken_mcp_loop_otlp.json`, `r3_leaky_pii_tenant_otlp.json`), OpenInference/OpenLIT comparison samples, Langfuse regression and 20-item judge calibration datasets, and CI evaluation gate policies.
- Opt-in Docker Compose profiles (`phoenix`, `otel`, `openlit`, `langfuse`) with pinned image tags and fail-closed OTel Collector redaction examples.
- Preflight `scripts/doctor.py` and `scripts/doctor.mjs` checks, `scripts/cli.py`, and `scripts/verify_fault_detection.mjs` negative-control suite.
- GitHub Actions CI (`ci.yml`), GitHub Codespaces devcontainer configuration, MIT `LICENSE`, `SECURITY.md`, `CONTRIBUTING.md`, and lab issue template.
