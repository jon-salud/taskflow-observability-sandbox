"""Langfuse dataset export, LLM-as-a-Judge calibration, and CI evaluation gates."""
from __future__ import annotations

import os
from typing import Any, Literal, Sequence

from pydantic import BaseModel

from taskflow_obs.trace_assertions import SpanRecord


class JudgeCalibrationResult(BaseModel):
    item_count: int
    within_one_ratio: float
    weighted_kappa: float
    position_bias_rate: float
    passed: bool


class CIGateResult(BaseModel):
    passed: bool
    faithfulness: float
    faithfulness_drop: float
    token_cost_delta_ratio: float
    reasons: list[str]


def export_trace_to_langfuse_item(
    spans: Sequence[SpanRecord],
    expected_output: str,
    failure_mode: str,
) -> dict[str, Any]:
    """Build a deterministic Langfuse-compatible dataset item payload from a trace."""
    if not spans:
        raise ValueError("Cannot export empty span list to dataset")
    root = next((s for s in spans if s.parent_span_id is None), spans[0])
    chat = next((s for s in spans if s.attributes.get("gen_ai.operation.name") == "chat"), root)
    return {
        "id": f"ds-{root.trace_id[:12]}",
        "trace_id": root.trace_id,
        "conversation_id": root.attributes.get("gen_ai.conversation.id", "unknown"),
        "expected_output": expected_output,
        "metadata": {
            "failure_mode": failure_mode,
            "model": chat.attributes.get("gen_ai.request.model", "unknown"),
            "input_tokens": int(chat.attributes.get("gen_ai.usage.input_tokens", 0)),
            "output_tokens": int(chat.attributes.get("gen_ai.usage.output_tokens", 0)),
            "finish_reasons": chat.attributes.get("gen_ai.response.finish_reasons", []),
        },
    }


def weighted_cohens_kappa(
    y1: Sequence[int],
    y2: Sequence[int],
    weights: Literal["linear", "quadratic"] = "quadratic",
    min_rating: int = 1,
    max_rating: int = 5,
) -> float:
    """Compute linear or quadratic weighted Cohen's kappa over ordinal ratings."""
    if len(y1) != len(y2) or not y1:
        raise ValueError("Rating sequences must be non-empty and equal length")
    k = max_rating - min_rating + 1
    n = len(y1)
    obs = [[0.0] * k for _ in range(k)]
    hist1 = [0.0] * k
    hist2 = [0.0] * k
    for a, b in zip(y1, y2):
        ia = a - min_rating
        ib = b - min_rating
        if not (0 <= ia < k and 0 <= ib < k):
            raise ValueError(f"Rating out of range [{min_rating}, {max_rating}]: {(a, b)}")
        obs[ia][ib] += 1.0
        hist1[ia] += 1.0
        hist2[ib] += 1.0

    num = 0.0
    den = 0.0
    denom_span = float(max(k - 1, 1))
    for i in range(k):
        for j in range(k):
            diff = abs(i - j) / denom_span
            w = diff if weights == "linear" else diff * diff
            expected = (hist1[i] * hist2[j]) / n
            num += w * obs[i][j]
            den += w * expected
    if den == 0.0:
        return 1.0 if num == 0.0 else 0.0
    return 1.0 - (num / den)


def evaluate_judge_calibration(
    pairs: Sequence[dict[str, Any]],
    min_items: int = 20,
    min_within_one: float = 0.90,
    min_kappa: float = 0.70,
    max_position_bias: float = 0.15,
) -> JudgeCalibrationResult:
    fault = os.environ.get("TASKFLOW_OBS_FAULT_MODE", "").strip()
    effective_pairs = list(pairs)
    if fault == "judge-uncalibrated":
        effective_pairs = [
            {
                "id": p["id"],
                "human_score": p["human_score"],
                "judge_score": 5 if idx % 2 == 0 else 1,
                "judge_swapped_score": 1 if idx % 2 == 0 else 5,
            }
            for idx, p in enumerate(effective_pairs)
        ]

    humans = [int(p["human_score"]) for p in effective_pairs]
    judges = [int(p["judge_score"]) for p in effective_pairs]
    swapped = [int(p.get("judge_swapped_score", p["judge_score"])) for p in effective_pairs]

    within_one = sum(1 for h, j in zip(humans, judges) if abs(h - j) <= 1) / len(effective_pairs)
    kappa = weighted_cohens_kappa(humans, judges, weights="quadratic")
    bias_rate = sum(1 for j, s in zip(judges, swapped) if j != s) / len(effective_pairs)
    passed = (
        len(effective_pairs) >= min_items
        and within_one >= min_within_one
        and kappa >= min_kappa
        and bias_rate <= max_position_bias
    )
    return JudgeCalibrationResult(
        item_count=len(effective_pairs),
        within_one_ratio=round(within_one, 4),
        weighted_kappa=round(kappa, 4),
        position_bias_rate=round(bias_rate, 4),
        passed=passed,
    )


def evaluate_ci_gate(
    baseline: dict[str, Any],
    candidate: dict[str, Any],
    policy: dict[str, Any],
) -> CIGateResult:
    fault = os.environ.get("TASKFLOW_OBS_FAULT_MODE", "").strip()
    cand_faith = float(candidate["mean_faithfulness"])
    cand_tokens = float(candidate["mean_total_tokens"])
    if fault == "faithfulness-drop":
        cand_faith = 0.68
    elif fault == "token-cost-spike":
        cand_tokens = float(baseline["mean_total_tokens"]) * 1.28

    base_faith = float(baseline["mean_faithfulness"])
    base_tokens = float(baseline["mean_total_tokens"])
    faith_drop = max(0.0, base_faith - cand_faith)
    cost_delta = (cand_tokens - base_tokens) / base_tokens

    reasons: list[str] = []
    if cand_faith < float(policy["min_faithfulness"]):
        reasons.append(f"Faithfulness {cand_faith:.2f} < min_faithfulness {policy['min_faithfulness']:.2f}")
    if faith_drop > float(policy["max_faithfulness_drop"]):
        reasons.append(f"Faithfulness dropped by {faith_drop:.2f} > {policy['max_faithfulness_drop']:.2f}")
    if cost_delta > float(policy["max_token_cost_spike_ratio"]):
        reasons.append(
            f"Token cost spike {cost_delta * 100:.1f}% > {float(policy['max_token_cost_spike_ratio']) * 100:.1f}%"
        )

    return CIGateResult(
        passed=len(reasons) == 0,
        faithfulness=round(cand_faith, 4),
        faithfulness_drop=round(faith_drop, 4),
        token_cost_delta_ratio=round(cost_delta, 4),
        reasons=reasons,
    )
