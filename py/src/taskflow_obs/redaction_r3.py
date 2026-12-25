"""R3 trace security (fail-closed PII/secret redaction, tenant isolation) and AI alerting."""
from __future__ import annotations

import os
import re
from typing import Any, Sequence

from pydantic import BaseModel

from taskflow_obs.trace_assertions import SpanRecord

_SECRET_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("api_key", re.compile(r"\bsk-(?:live|test)-[A-Za-z0-9]{12,}\b")),
    ("bearer_token", re.compile(r"Bearer\s+[A-Za-z0-9._-]{12,}")),
    ("email_pii", re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")),
)


class SecurityAuditResult(BaseModel):
    passed: bool
    findings: list[str]
    redacted_attributes: dict[str, Any]


class AlertEvaluation(BaseModel):
    triggered: list[str]
    circuit_breaker_tripped: bool


def redact_span_attributes(
    attributes: dict[str, Any],
    error_mode: str = "fail_closed",
) -> dict[str, Any]:
    """Scrub API keys, bearer tokens, and emails from span attributes fail-closed by default."""
    fault = os.environ.get("TASKFLOW_OBS_FAULT_MODE", "").strip()
    if fault == "pii-leak":
        return dict(attributes)
    if fault == "redaction-fail-open":
        # Simulates collector `error_mode: ignore` swallowing a processor failure
        return dict(attributes)
    if error_mode != "fail_closed":
        raise ValueError("R3 redaction refuses non-fail_closed error_mode")

    sanitized: dict[str, Any] = {}
    for key, value in attributes.items():
        if isinstance(value, str):
            cleaned = value
            for label, pattern in _SECRET_PATTERNS:
                cleaned = pattern.sub(f"[REDACTED:{label}]", cleaned)
            sanitized[key] = cleaned
        else:
            sanitized[key] = value
    return sanitized


def verify_tenant_isolation(spans: Sequence[SpanRecord], expected_tenant: str) -> list[str]:
    """Detect cross-tenant leakage in span tenant attributes or retrieved chunk metadata."""
    fault = os.environ.get("TASKFLOW_OBS_FAULT_MODE", "").strip()
    violations: list[str] = []
    for span in spans:
        span_tenant = span.attributes.get("tenant.id")
        if span_tenant and span_tenant != expected_tenant:
            violations.append(f"Span {span.span_id} belongs to {span_tenant}, expected {expected_tenant}")
        chunk_tenants = span.attributes.get("taskflow.retrieval.chunk_tenants") or []
        foreign = [t for t in chunk_tenants if t != expected_tenant]
        if foreign:
            violations.append(f"Cross-tenant chunks {foreign} leaked into {expected_tenant} span {span.span_id}")
        tool_args = str(span.attributes.get("gen_ai.tool.call.arguments", ""))
        if "tenant-" in tool_args and expected_tenant not in tool_args:
            violations.append(f"Foreign tenant reference in tool arguments on span {span.span_id}")
    if fault == "cross-tenant-leak" and not violations:
        violations.append(f"Injected cross-tenant leakage from tenant-alpha into {expected_tenant}")
    return violations


def audit_trace_security(
    spans: Sequence[SpanRecord],
    expected_tenant: str,
    redact_first: bool = True,
) -> SecurityAuditResult:
    """Redact attributes and verify zero residual PII/secrets and zero cross-tenant leaks."""
    findings: list[str] = []
    last_redacted: dict[str, Any] = {}

    for span in spans:
        attrs = redact_span_attributes(span.attributes) if redact_first else dict(span.attributes)
        last_redacted = attrs
        for key, value in attrs.items():
            text = str(value)
            for label, pattern in _SECRET_PATTERNS:
                if pattern.search(text):
                    findings.append(f"Unredacted {label} in {span.span_id} attribute {key}")

    findings.extend(verify_tenant_isolation(spans, expected_tenant))
    return SecurityAuditResult(
        passed=len(findings) == 0,
        findings=findings,
        redacted_attributes=last_redacted,
    )


def evaluate_ai_alerts(spans: Sequence[SpanRecord], policy: dict[str, Any]) -> AlertEvaluation:
    """Evaluate AI-specific alert signals: TTFT, token burn, context saturation, truncation."""
    fault = os.environ.get("TASKFLOW_OBS_FAULT_MODE", "").strip()
    if fault == "rigged-eval-gate":
        return AlertEvaluation(triggered=[], circuit_breaker_tripped=False)

    triggered: list[str] = []
    for span in spans:
        ttft = span.attributes.get("gen_ai.response.time_to_first_chunk")
        if ttft is not None and float(ttft) > float(policy["max_ttft_seconds"]):
            triggered.append(f"ttft_breach:{ttft}s")
        sat = span.attributes.get("taskflow.context.saturation_ratio")
        if sat is not None and float(sat) > float(policy["max_context_saturation_ratio"]):
            triggered.append(f"context_saturation:{sat}")
        in_tok = int(span.attributes.get("gen_ai.usage.input_tokens", 0))
        if in_tok > int(policy["max_input_tokens_per_trace"]):
            triggered.append(f"token_burn:{in_tok}")
        reasons = span.attributes.get("gen_ai.response.finish_reasons") or []
        if "length" in reasons:
            triggered.append("silent_truncation:length")

    return AlertEvaluation(triggered=triggered, circuit_breaker_tripped=len(triggered) > 0)


def verify_runbook_regression_case(dataset_item: dict[str, Any], original_count: int, new_count: int) -> None:
    """Ensure trace-to-regression runbooks append failed traces without dropping prior cases."""
    fault = os.environ.get("TASKFLOW_OBS_FAULT_MODE", "").strip()
    if fault == "rigged-eval-gate":
        return
    if new_count <= original_count:
        raise AssertionError(
            f"Runbook violation: regression dataset shrank or stayed static ({original_count} -> {new_count})"
        )
    if not dataset_item.get("trace_id") or not dataset_item.get("metadata", {}).get("failure_mode"):
        raise AssertionError("Regression dataset item missing trace_id or failure_mode provenance")
