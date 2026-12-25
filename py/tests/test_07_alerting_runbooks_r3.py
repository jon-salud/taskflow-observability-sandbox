import json
from pathlib import Path

import pytest

from taskflow_obs import (
    TaskFlowObsAgent,
    evaluate_ai_alerts,
    export_trace_to_langfuse_item,
    load_otlp_json_spans,
    verify_runbook_regression_case,
)

FIXTURES = Path(__file__).resolve().parents[2] / "fixtures"


def test_r3_ai_alerts_stay_quiet_on_healthy_and_trip_on_truncation() -> None:
    policy = json.loads((FIXTURES / "policies" / "ci_eval_policy.json").read_text(encoding="utf-8"))
    agent = TaskFlowObsAgent()
    run = agent.run_chat_turn("Summarize weekly billing tickets")
    alerts = evaluate_ai_alerts(run.spans, policy)
    assert not alerts.circuit_breaker_tripped, f"Unexpected alerts fired: {alerts.triggered}"

    broken = load_otlp_json_spans(FIXTURES / "traces" / "broken_max_tokens_otlp.json")
    broken_alerts = evaluate_ai_alerts(broken, policy)
    assert broken_alerts.circuit_breaker_tripped, "Expected truncation alert to trip circuit breaker"


def test_r3_trace_to_regression_runbook_enforces_monotonic_dataset_growth() -> None:
    agent = TaskFlowObsAgent()
    run = agent.run_rag_query("Check refund policy")
    item = export_trace_to_langfuse_item(run.spans, expected_output="5 business days", failure_mode="low_retrieval")
    verify_runbook_regression_case(item, original_count=10, new_count=11)

    with pytest.raises(AssertionError, match="shrank"):
        verify_runbook_regression_case(item, original_count=10, new_count=9)
