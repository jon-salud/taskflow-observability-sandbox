import json
from pathlib import Path

from taskflow_obs import (
    TaskFlowObsAgent,
    evaluate_ci_gate,
    evaluate_judge_calibration,
    export_trace_to_langfuse_item,
)

FIXTURES = Path(__file__).resolve().parents[2] / "fixtures"


def test_langfuse_dataset_export_and_judge_calibration() -> None:
    agent = TaskFlowObsAgent()
    run = agent.run_chat_turn("Explain refund SLA")
    item = export_trace_to_langfuse_item(run.spans, expected_output="5 business days", failure_mode="none")
    assert item["metadata"]["model"] == "gpt-4o-mini"

    dataset = json.loads((FIXTURES / "datasets" / "langfuse_regression_baseline.json").read_text(encoding="utf-8"))
    cal = evaluate_judge_calibration(dataset["judge_calibration_pairs"])
    assert cal.passed, f"Judge calibration failed: {cal}"
    assert cal.weighted_kappa >= 0.70


def test_ci_gate_passes_healthy_candidate_and_flags_regressions() -> None:
    dataset = json.loads((FIXTURES / "datasets" / "langfuse_regression_baseline.json").read_text(encoding="utf-8"))
    policy = json.loads((FIXTURES / "policies" / "ci_eval_policy.json").read_text(encoding="utf-8"))
    versions = dataset["prompt_versions"]

    healthy = evaluate_ci_gate(versions["v1"], versions["v2_healthy"], policy)
    assert healthy.passed, f"CI gate unexpectedly failed: {healthy.reasons}"

    dropped = evaluate_ci_gate(versions["v1"], versions["v2_faithfulness_drop"], policy)
    assert not dropped.passed
    assert any("Faithfulness" in r for r in dropped.reasons)

    spiked = evaluate_ci_gate(versions["v1"], versions["v2_token_spike"], policy)
    assert not spiked.passed
    assert any("Token cost spike" in r for r in spiked.reasons)
