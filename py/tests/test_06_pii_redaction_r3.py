from pathlib import Path

import pytest

from taskflow_obs import (
    SpanRecord,
    audit_trace_security,
    load_otlp_json_spans,
    redact_span_attributes,
)

FIXTURES = Path(__file__).resolve().parents[2] / "fixtures" / "traces"


def test_r3_redaction_scrubs_secrets_and_rejects_non_fail_closed() -> None:
    raw_attrs = {
        "gen_ai.operation.name": "chat",
        "gen_ai.input.messages": "Contact alice.chen@example.com with Bearer tok_synthetic_998877665544",
        "gen_ai.tool.call.arguments": '{"apiKey":"sk-test-SYNTHETIC0000001234"}',
    }
    clean = redact_span_attributes(raw_attrs)
    assert "alice.chen@example.com" not in clean["gen_ai.input.messages"]
    assert "tok_synthetic_998877665544" not in clean["gen_ai.input.messages"]
    assert "sk-test-SYNTHETIC0000001234" not in clean["gen_ai.tool.call.arguments"]

    with pytest.raises(ValueError, match="fail_closed"):
        redact_span_attributes(raw_attrs, error_mode="ignore")


def test_r3_audit_passes_clean_tenant_trace_and_catches_cross_tenant_leak_fixture() -> None:
    clean_span = SpanRecord(
        trace_id="4bf92f3577b34da6a3ce929d0e0e4736",
        span_id="00f067aa0ba902b7",
        name="chat gpt-4o-mini",
        attributes={
            "gen_ai.operation.name": "chat",
            "tenant.id": "tenant-acme",
            "gen_ai.input.messages": "Customer alice.chen@example.com asked about invoice #8812",
            "taskflow.retrieval.chunk_tenants": ["tenant-acme"],
        },
    )
    audit = audit_trace_security([clean_span], expected_tenant="tenant-acme")
    assert audit.passed, f"Security audit failed: {audit.findings}"

    leaky = load_otlp_json_spans(FIXTURES / "r3_leaky_pii_tenant_otlp.json")
    leaky_audit = audit_trace_security(leaky, expected_tenant="tenant-beta", redact_first=False)
    assert not leaky_audit.passed
    assert any("Cross-tenant chunks" in f for f in leaky_audit.findings)
    assert any("Unredacted" in f for f in leaky_audit.findings)
