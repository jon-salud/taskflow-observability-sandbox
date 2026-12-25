"""OpenTelemetry GenAI Semantic Conventions, MCP propagation, and stack mappers."""
from __future__ import annotations

import re
from typing import Any

GEN_AI_OPERATIONS = frozenset({
    "invoke_agent",
    "chat",
    "retrieval",
    "execute_tool",
    "embeddings",
})

REQUIRED_CHAT_ATTRIBUTES = (
    "gen_ai.operation.name",
    "gen_ai.provider.name",
    "gen_ai.request.model",
    "gen_ai.usage.input_tokens",
    "gen_ai.usage.output_tokens",
    "gen_ai.response.finish_reasons",
    "gen_ai.response.time_to_first_chunk",
)

_TRACEPARENT_RE = re.compile(r"^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$")


def parse_traceparent(header: str) -> dict[str, str]:
    """Validate and split a W3C traceparent header (`version-traceid-parentid-flags`)."""
    match = _TRACEPARENT_RE.match(header.strip())
    if not match:
        raise ValueError(f"Invalid W3C traceparent header: {header!r}")
    trace_id, parent_id, flags = match.groups()
    if trace_id == "0" * 32 or parent_id == "0" * 16:
        raise ValueError("W3C traceparent traceId and parentId must be non-zero")
    return {"version": "00", "trace_id": trace_id, "parent_id": parent_id, "flags": flags}


def inject_mcp_meta_traceparent(
    params: dict[str, Any],
    trace_id: str,
    span_id: str,
    sampled: bool = True,
) -> dict[str, Any]:
    """Inject W3C traceparent into MCP JSON-RPC `params._meta` for stdio/HTTP transport parity."""
    flags = "01" if sampled else "00"
    traceparent = f"00-{trace_id}-{span_id}-{flags}"
    parse_traceparent(traceparent)
    updated = dict(params)
    meta = dict(updated.get("_meta") or {})
    meta["traceparent"] = traceparent
    updated["_meta"] = meta
    return updated


def normalize_span_attributes(attrs: dict[str, Any]) -> dict[str, Any]:
    """Normalize legacy `gen_ai.system` and OpenInference keys to OTel GenAI Semantic Conventions."""
    out = dict(attrs)

    if "gen_ai.provider.name" not in out:
        if "gen_ai.system" in out:
            out["gen_ai.provider.name"] = out["gen_ai.system"]
        elif "llm.provider" in out:
            out["gen_ai.provider.name"] = out["llm.provider"]

    if "gen_ai.request.model" not in out and "llm.model_name" in out:
        out["gen_ai.request.model"] = out["llm.model_name"]
    if "gen_ai.usage.input_tokens" not in out and "llm.token_count.prompt" in out:
        out["gen_ai.usage.input_tokens"] = out["llm.token_count.prompt"]
    if "gen_ai.usage.output_tokens" not in out and "llm.token_count.completion" in out:
        out["gen_ai.usage.output_tokens"] = out["llm.token_count.completion"]
    if "gen_ai.conversation.id" not in out and "session.id" in out:
        out["gen_ai.conversation.id"] = out["session.id"]

    if "gen_ai.operation.name" not in out and "openinference.span.kind" in out:
        kind_map = {
            "AGENT": "invoke_agent",
            "LLM": "chat",
            "RETRIEVER": "retrieval",
            "TOOL": "execute_tool",
            "EMBEDDING": "embeddings",
        }
        mapped = kind_map.get(str(out["openinference.span.kind"]).upper())
        if mapped:
            out["gen_ai.operation.name"] = mapped

    return out
