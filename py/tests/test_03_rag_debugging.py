from pathlib import Path

import pytest

from taskflow_obs import (
    TaskFlowObsAgent,
    assert_rag_retrieval_quality,
    assert_trace_tree_valid,
    load_otlp_json_spans,
)

FIXTURES = Path(__file__).resolve().parents[2] / "fixtures" / "traces"


def test_rag_pipeline_retrieval_and_faithfulness_pass() -> None:
    agent = TaskFlowObsAgent()
    result = agent.run_rag_query("What is the refund turnaround?")
    assert_trace_tree_valid(result.spans)
    assert_rag_retrieval_quality(result.spans, min_chunk_score=0.45, min_faithfulness=0.85)


def test_recorded_low_score_rag_fixture_is_isolated_as_retrieval_failure() -> None:
    broken = load_otlp_json_spans(FIXTURES / "broken_rag_low_score_otlp.json")
    with pytest.raises(AssertionError, match="top_score=0.38 < 0.45"):
        assert_rag_retrieval_quality(broken, min_chunk_score=0.45)
