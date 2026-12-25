"""Deterministic TaskFlow AI & MCP agent emitting real OpenTelemetry SDK spans."""
from __future__ import annotations

import json
import os
from typing import Any

from opentelemetry import trace
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter
from pydantic import BaseModel

from taskflow_obs.otel_conventions import inject_mcp_meta_traceparent
from taskflow_obs.trace_assertions import SpanRecord, spans_from_otel_sdk


def active_fault_mode() -> str:
    """Read the currently configured fault injection mode."""
    return os.environ.get("TASKFLOW_OBS_FAULT_MODE", "").strip()


class AgentRunResult(BaseModel):
    http_status: int
    answer: str
    tenant_id: str
    conversation_id: str
    spans: list[SpanRecord]
    mcp_meta: dict[str, Any] | None = None


class TaskFlowObsAgent:
    """Offline deterministic agent instrumented with a local OTel TracerProvider."""

    def __init__(self, service_name: str = "taskflow-support-agent", tenant_id: str = "tenant-acme") -> None:
        self.service_name = service_name
        self.tenant_id = tenant_id

    def _new_tracer(self) -> tuple[TracerProvider, InMemorySpanExporter, trace.Tracer]:
        exporter = InMemorySpanExporter()
        provider = TracerProvider(
            resource=Resource.create({"service.name": self.service_name, "tenant.id": self.tenant_id})
        )
        provider.add_span_processor(SimpleSpanProcessor(exporter))
        return provider, exporter, provider.get_tracer("taskflow_obs", "1.0.0")

    def run_chat_turn(
        self,
        prompt: str,
        conversation_id: str = "conv-local-001",
        max_tokens: int = 512,
    ) -> AgentRunResult:
        fault = active_fault_mode()
        provider, exporter, tracer = self._new_tracer()
        with tracer.start_as_current_span("invoke_agent taskflow-support") as root:
            root.set_attribute("gen_ai.operation.name", "invoke_agent")
            root.set_attribute("gen_ai.provider.name", "mock-openai")
            root.set_attribute("gen_ai.conversation.id", conversation_id)
            root.set_attribute("tenant.id", self.tenant_id)
            root.set_attribute("http.response.status_code", 200)

            with tracer.start_as_current_span("chat gpt-4o-mini") as chat_span:
                chat_span.set_attribute("gen_ai.operation.name", "chat")
                if fault != "missing-otel-attrs":
                    chat_span.set_attribute("gen_ai.provider.name", "mock-openai")
                    chat_span.set_attribute("gen_ai.usage.input_tokens", 512)
                    chat_span.set_attribute("gen_ai.response.time_to_first_chunk", 4.2 if fault == "ttft-context-saturation" else 0.34)
                chat_span.set_attribute("gen_ai.request.model", "gpt-4o-mini")
                chat_span.set_attribute("gen_ai.request.max_tokens", 64 if fault == "max-tokens-truncation" else max_tokens)

                if fault == "max-tokens-truncation":
                    chat_span.set_attribute("gen_ai.usage.output_tokens", 64)
                    chat_span.set_attribute("gen_ai.response.finish_reasons", ["length"])
                    answer = '{"summary":"Your invoice #8812 qualifies for a partial'
                elif fault == "ttft-context-saturation":
                    chat_span.set_attribute("gen_ai.usage.input_tokens", 121000)
                    chat_span.set_attribute("gen_ai.usage.output_tokens", 140)
                    chat_span.set_attribute("gen_ai.response.finish_reasons", ["stop"])
                    chat_span.set_attribute("taskflow.context.window_tokens", 128000)
                    chat_span.set_attribute("taskflow.context.saturation_ratio", 0.945)
                    answer = '{"summary":"Processed with saturated context window."}'
                else:
                    chat_span.set_attribute("gen_ai.usage.output_tokens", 142)
                    chat_span.set_attribute("gen_ai.response.finish_reasons", ["stop"])
                    chat_span.set_attribute("taskflow.context.window_tokens", 128000)
                    chat_span.set_attribute("taskflow.context.saturation_ratio", 0.005)
                    answer = json.dumps({"summary": f"Handled prompt: {prompt[:40]}", "status": "ok"})

        provider.shutdown()
        return AgentRunResult(
            http_status=200,
            answer=answer,
            tenant_id=self.tenant_id,
            conversation_id=conversation_id,
            spans=spans_from_otel_sdk(exporter.get_finished_spans()),
        )

    def run_rag_query(self, query: str, conversation_id: str = "conv-rag-001") -> AgentRunResult:
        fault = active_fault_mode()
        provider, exporter, tracer = self._new_tracer()
        with tracer.start_as_current_span("invoke_agent taskflow-rag") as root:
            root.set_attribute("gen_ai.operation.name", "invoke_agent")
            root.set_attribute("gen_ai.provider.name", "mock-openai")
            root.set_attribute("gen_ai.conversation.id", conversation_id)
            root.set_attribute("tenant.id", self.tenant_id)
            root.set_attribute("http.response.status_code", 200)

            with tracer.start_as_current_span("embeddings text-embedding-3-small") as emb:
                emb.set_attribute("gen_ai.operation.name", "embeddings")
                emb.set_attribute("gen_ai.provider.name", "mock-openai")
                emb.set_attribute("gen_ai.request.model", "text-embedding-3-small")
                emb.set_attribute("gen_ai.usage.input_tokens", 36)

            with tracer.start_as_current_span("retrieval taskflow-kb") as ret:
                ret.set_attribute("gen_ai.operation.name", "retrieval")
                ret.set_attribute("gen_ai.retrieval.top_k", 3)
                if fault == "rag-low-score-hallucination":
                    docs = [{"id": "kb-archive-19", "score": 0.38}, {"id": "kb-faq-44", "score": 0.29}]
                else:
                    docs = [{"id": "kb-refund-01", "score": 0.88}, {"id": "kb-sla-02", "score": 0.79}]
                ret.set_attribute("taskflow.retrieval.top_score", max(d["score"] for d in docs))
                ret.set_attribute("taskflow.retrieval.min_score", min(d["score"] for d in docs))
                ret.set_attribute("gen_ai.retrieval.documents", json.dumps(docs))

            with tracer.start_as_current_span("chat gpt-4o-mini") as chat_span:
                chat_span.set_attribute("gen_ai.operation.name", "chat")
                chat_span.set_attribute("gen_ai.provider.name", "mock-openai")
                chat_span.set_attribute("gen_ai.request.model", "gpt-4o-mini")
                chat_span.set_attribute("gen_ai.usage.input_tokens", 640)
                chat_span.set_attribute("gen_ai.usage.output_tokens", 118)
                chat_span.set_attribute("gen_ai.response.time_to_first_chunk", 0.38)
                chat_span.set_attribute("gen_ai.response.finish_reasons", ["stop"])
                chat_span.set_attribute("taskflow.eval.faithfulness", 0.31 if fault == "rag-low-score-hallucination" else 0.94)
                answer = (
                    "Refunds take 45 business days unconditionally."
                    if fault == "rag-low-score-hallucination"
                    else f"Based on kb-refund-01 for '{query}', refunds process in 5 business days."
                )

        provider.shutdown()
        return AgentRunResult(
            http_status=200,
            answer=answer,
            tenant_id=self.tenant_id,
            conversation_id=conversation_id,
            spans=spans_from_otel_sdk(exporter.get_finished_spans()),
        )

    def run_mcp_inventory_agent(self, sku: str = "SKU-404", conversation_id: str = "conv-mcp-001") -> AgentRunResult:
        fault = active_fault_mode()
        provider, exporter, tracer = self._new_tracer()
        mcp_meta: dict[str, Any] = {}
        call_count = 6 if fault == "mcp-runaway-loop" else 1
        tokens_per_call = 7534 if fault == "mcp-runaway-loop" else 820

        with tracer.start_as_current_span("invoke_agent taskflow-inventory-agent") as root:
            root.set_attribute("gen_ai.operation.name", "invoke_agent")
            root.set_attribute("gen_ai.provider.name", "mock-openai")
            root.set_attribute("gen_ai.conversation.id", conversation_id)
            root.set_attribute("mcp.protocol.version", "2025-11-25")
            root.set_attribute("mcp.session.id", "mcp-sess-991")
            root.set_attribute("gen_ai.usage.input_tokens", call_count * tokens_per_call)
            root.set_attribute("gen_ai.usage.output_tokens", 120 * call_count)
            root.set_attribute("http.response.status_code", 200)

            ctx = root.get_span_context()
            mcp_params = inject_mcp_meta_traceparent(
                {"name": "search_inventory", "arguments": {"sku": sku}},
                f"{ctx.trace_id:032x}",
                f"{ctx.span_id:016x}",
            )
            mcp_meta = mcp_params["_meta"]

            for idx in range(call_count):
                with tracer.start_as_current_span("tools/call search_inventory") as tool_span:
                    tool_span.set_attribute("gen_ai.operation.name", "execute_tool")
                    tool_span.set_attribute("gen_ai.tool.name", "search_inventory")
                    tool_span.set_attribute("mcp.method.name", "tools/call")
                    tool_span.set_attribute("mcp.session.id", "mcp-sess-991")
                    tool_span.set_attribute("taskflow.tool.iteration", idx + 1)
                    tool_span.set_attribute("gen_ai.usage.input_tokens", tokens_per_call)

        provider.shutdown()
        return AgentRunResult(
            http_status=200,
            answer=f"Inventory check complete for {sku} ({call_count} tool call(s)).",
            tenant_id=self.tenant_id,
            conversation_id=conversation_id,
            spans=spans_from_otel_sdk(exporter.get_finished_spans()),
            mcp_meta=mcp_meta,
        )
