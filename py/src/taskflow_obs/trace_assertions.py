"""OTel GenAI span parser and tester-first pass/fail trace assertions."""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Sequence

from opentelemetry.sdk.trace import ReadableSpan
from pydantic import BaseModel, Field

from taskflow_obs.otel_conventions import REQUIRED_CHAT_ATTRIBUTES, normalize_span_attributes, parse_traceparent


class SpanRecord(BaseModel):
    trace_id: str
    span_id: str
    parent_span_id: str | None = None
    name: str
    kind: int = 1
    status_code: int = 1
    attributes: dict[str, Any] = Field(default_factory=dict)


def _decode_otlp_value(val: dict[str, Any]) -> Any:
    if "stringValue" in val:
        return val["stringValue"]
    if "intValue" in val:
        return int(val["intValue"])
    if "doubleValue" in val:
        return float(val["doubleValue"])
    if "boolValue" in val:
        return bool(val["boolValue"])
    if "arrayValue" in val:
        return [_decode_otlp_value(v) for v in val["arrayValue"].get("values", [])]
    return val


def load_otlp_json_spans(path: str | Path) -> list[SpanRecord]:
    """Load proto3 OTLP/JSON recorded trace fixtures into normalized SpanRecord objects."""
    payload = json.loads(Path(path).read_text(encoding="utf-8"))
    records: list[SpanRecord] = []
    for res_span in payload.get("resourceSpans", []):
        res_attrs = {a["key"]: _decode_otlp_value(a["value"]) for a in res_span.get("resource", {}).get("attributes", [])}
        for scope_span in res_span.get("scopeSpans", []):
            for raw in scope_span.get("spans", []):
                attrs = dict(res_attrs)
                for a in raw.get("attributes", []):
                    attrs[a["key"]] = _decode_otlp_value(a["value"])
                records.append(
                    SpanRecord(
                        trace_id=raw["traceId"],
                        span_id=raw["spanId"],
                        parent_span_id=raw.get("parentSpanId"),
                        name=raw["name"],
                        kind=int(raw.get("kind", 1)),
                        status_code=int(raw.get("status", {}).get("code", 1)),
                        attributes=normalize_span_attributes(attrs),
                    )
                )
    return records


def spans_from_otel_sdk(spans: Sequence[ReadableSpan]) -> list[SpanRecord]:
    """Convert live OpenTelemetry SDK ReadableSpan items into SpanRecord models."""
    out: list[SpanRecord] = []
    for span in spans:
        ctx = span.get_span_context()
        attrs = dict(span.attributes or {})
        if span.resource and span.resource.attributes:
            merged = dict(span.resource.attributes)
            merged.update(attrs)
            attrs = merged
        out.append(
            SpanRecord(
                trace_id=f"{ctx.trace_id:032x}",
                span_id=f"{ctx.span_id:016x}",
                parent_span_id=f"{span.parent.span_id:016x}" if span.parent else None,
                name=span.name,
                kind=int(span.kind.value),
                status_code=1 if span.status.is_ok else 2,
                attributes=normalize_span_attributes(attrs),
            )
        )
    return out


def assert_trace_tree_valid(spans: Sequence[SpanRecord]) -> None:
    if not spans:
        raise AssertionError("Trace contains zero spans")
    trace_ids = {s.trace_id for s in spans}
    if len(trace_ids) != 1:
        raise AssertionError(f"Expected 1 trace_id across span tree, found {sorted(trace_ids)}")
    span_ids = {s.span_id for s in spans}
    roots = [s for s in spans if s.parent_span_id is None]
    if not roots:
        raise AssertionError("Trace tree is missing a root span (parent_span_id is None)")
    orphans = [s.span_id for s in spans if s.parent_span_id is not None and s.parent_span_id not in span_ids]
    if orphans:
        raise AssertionError(f"Orphan spans missing parent in trace: {orphans}")


def assert_no_truncation(spans: Sequence[SpanRecord]) -> None:
    chat_spans = [s for s in spans if s.attributes.get("gen_ai.operation.name") == "chat"]
    if not chat_spans:
        raise AssertionError("No `chat` span found in trace")
    for span in chat_spans:
        reasons = span.attributes.get("gen_ai.response.finish_reasons") or []
        if "length" in reasons:
            raise AssertionError(
                f"Silent truncation on span {span.span_id}: finish_reasons={reasons} despite HTTP 200"
            )


def assert_span_coverage(spans: Sequence[SpanRecord]) -> None:
    chat_spans = [s for s in spans if s.attributes.get("gen_ai.operation.name") == "chat"]
    if not chat_spans:
        raise AssertionError("Expected at least one `chat` span")
    for span in chat_spans:
        missing = [k for k in REQUIRED_CHAT_ATTRIBUTES if k not in span.attributes]
        if missing:
            raise AssertionError(f"Chat span {span.span_id} missing required OTel GenAI attributes: {missing}")


def assert_rag_retrieval_quality(
    spans: Sequence[SpanRecord],
    min_chunk_score: float = 0.45,
    min_faithfulness: float = 0.85,
) -> None:
    retrieval_spans = [s for s in spans if s.attributes.get("gen_ai.operation.name") == "retrieval"]
    if not retrieval_spans:
        raise AssertionError("Expected at least one `retrieval` span for RAG pipeline")
    for rspan in retrieval_spans:
        top_score = float(rspan.attributes.get("taskflow.retrieval.top_score", 0.0))
        if top_score < min_chunk_score:
            raise AssertionError(
                f"Retrieval failure on {rspan.span_id}: top_score={top_score:.2f} < {min_chunk_score:.2f}"
            )
    for cspan in [s for s in spans if s.attributes.get("gen_ai.operation.name") == "chat"]:
        faithfulness = cspan.attributes.get("taskflow.eval.faithfulness")
        if faithfulness is not None and float(faithfulness) < min_faithfulness:
            raise AssertionError(f"Generation faithfulness {faithfulness} < {min_faithfulness}")


def assert_token_and_tool_budget(
    spans: Sequence[SpanRecord],
    max_tool_calls: int = 3,
    max_input_tokens: int = 12000,
    mcp_meta: dict[str, Any] | None = None,
) -> None:
    tool_spans = [s for s in spans if s.attributes.get("gen_ai.operation.name") == "execute_tool"]
    if len(tool_spans) > max_tool_calls:
        raise AssertionError(
            f"Runaway tool loop: {len(tool_spans)} execute_tool calls exceeds max_tool_calls={max_tool_calls}"
        )
    root_tokens = max((int(s.attributes.get("gen_ai.usage.input_tokens", 0)) for s in spans), default=0)
    sum_tool_tokens = sum(int(s.attributes.get("gen_ai.usage.input_tokens", 0)) for s in tool_spans)
    observed_tokens = max(root_tokens, sum_tool_tokens)
    if observed_tokens > max_input_tokens:
        raise AssertionError(
            f"Token budget exceeded: {observed_tokens} input_tokens > max_input_tokens={max_input_tokens}"
        )
    if mcp_meta is not None:
        if "traceparent" not in mcp_meta:
            raise AssertionError("MCP _meta missing W3C traceparent propagation key")
        parse_traceparent(str(mcp_meta["traceparent"]))
