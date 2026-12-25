from pathlib import Path

import pytest

from taskflow_obs import (
    TaskFlowObsAgent,
    assert_no_truncation,
    assert_trace_tree_valid,
    load_otlp_json_spans,
)

FIXTURES = Path(__file__).resolve().parents[2] / "fixtures" / "traces"


def test_healthy_chat_turn_has_valid_tree_and_stop_finish_reason() -> None:
    agent = TaskFlowObsAgent()
    result = agent.run_chat_turn("Summarize invoice #8812 refund eligibility")
    assert result.http_status == 200
    assert_trace_tree_valid(result.spans)
    assert_no_truncation(result.spans)


def test_recorded_healthy_and_truncated_otlp_fixtures() -> None:
    healthy = load_otlp_json_spans(FIXTURES / "healthy_chat_otlp.json")
    assert_trace_tree_valid(healthy)
    assert_no_truncation(healthy)

    broken = load_otlp_json_spans(FIXTURES / "broken_max_tokens_otlp.json")
    assert_trace_tree_valid(broken)
    with pytest.raises(AssertionError, match="finish_reasons"):
        assert_no_truncation(broken)
