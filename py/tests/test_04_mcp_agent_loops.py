from pathlib import Path

import pytest

from taskflow_obs import (
    TaskFlowObsAgent,
    assert_token_and_tool_budget,
    assert_trace_tree_valid,
    load_otlp_json_spans,
)

FIXTURES = Path(__file__).resolve().parents[2] / "fixtures" / "traces"


def test_mcp_inventory_agent_respects_tool_budget_and_meta_traceparent() -> None:
    agent = TaskFlowObsAgent()
    result = agent.run_mcp_inventory_agent("SKU-100")
    assert_trace_tree_valid(result.spans)
    assert_token_and_tool_budget(
        result.spans,
        max_tool_calls=3,
        max_input_tokens=12000,
        mcp_meta=result.mcp_meta,
    )


def test_recorded_runaway_mcp_loop_fixture_is_blocked() -> None:
    broken = load_otlp_json_spans(FIXTURES / "broken_mcp_loop_otlp.json")
    with pytest.raises(AssertionError, match="6 execute_tool calls"):
        assert_token_and_tool_budget(broken, max_tool_calls=3, max_input_tokens=12000)
