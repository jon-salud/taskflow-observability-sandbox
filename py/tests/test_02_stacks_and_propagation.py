import json
from pathlib import Path

from taskflow_obs import (
    TaskFlowObsAgent,
    assert_span_coverage,
    normalize_span_attributes,
    parse_traceparent,
)

FIXTURES = Path(__file__).resolve().parents[2] / "fixtures" / "traces"


def test_chat_span_meets_otel_genai_coverage() -> None:
    agent = TaskFlowObsAgent()
    result = agent.run_chat_turn("Check SLA status")
    assert_span_coverage(result.spans)


def test_openinference_and_openlit_normalize_to_genai_conventions() -> None:
    oi = json.loads((FIXTURES / "openinference_sample.json").read_text(encoding="utf-8"))
    oi_llm = normalize_span_attributes(oi["spans"][1]["attributes"])
    assert oi_llm["gen_ai.operation.name"] == "chat"
    assert oi_llm["gen_ai.provider.name"] == "openai"
    assert oi_llm["gen_ai.request.model"] == "gpt-4o-mini"

    ol = json.loads((FIXTURES / "openlit_sample.json").read_text(encoding="utf-8"))
    ol_chat = normalize_span_attributes(ol["spans"][0]["attributes"])
    assert ol_chat["gen_ai.provider.name"] == "openai"

    parsed = parse_traceparent("00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01")
    assert parsed["flags"] == "01"
