#!/usr/bin/env python3
"""TaskFlow Observability Sandbox CLI for trace replay, assertions, R3 audits, and CI gates."""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

SANDBOX_ROOT = Path(__file__).resolve().parent.parent
SRC_DIR = SANDBOX_ROOT / "py" / "src"
if str(SRC_DIR) not in sys.path:
    sys.path.insert(0, str(SRC_DIR))

from taskflow_obs import (  # noqa: E402
    TaskFlowObsAgent,
    assert_no_truncation,
    assert_rag_retrieval_quality,
    assert_span_coverage,
    assert_token_and_tool_budget,
    assert_trace_tree_valid,
    audit_trace_security,
    evaluate_ci_gate,
    load_otlp_json_spans,
)


def cmd_assert_trace(args: argparse.Namespace) -> int:
    spans = load_otlp_json_spans(args.file)
    assert_trace_tree_valid(spans)
    assert_no_truncation(spans)
    assert_span_coverage(spans)
    if any(s.attributes.get("gen_ai.operation.name") == "retrieval" for s in spans):
        assert_rag_retrieval_quality(spans, min_chunk_score=args.min_score)
    if any(s.attributes.get("gen_ai.operation.name") == "execute_tool" for s in spans):
        assert_token_and_tool_budget(spans, max_tool_calls=args.max_tools, max_input_tokens=args.max_tokens)
    print(f"PASS: {len(spans)} span(s) verified in {args.file}")
    return 0


def cmd_audit_r3(args: argparse.Namespace) -> int:
    spans = load_otlp_json_spans(args.file)
    res = audit_trace_security(spans, expected_tenant=args.tenant, redact_first=args.redact)
    print(json.dumps(res.model_dump(), indent=2))
    return 0 if res.passed else 1


def cmd_check_ci_gate(args: argparse.Namespace) -> int:
    dataset = json.loads(Path(args.dataset).read_text(encoding="utf-8"))
    policy = json.loads(Path(args.policy).read_text(encoding="utf-8"))
    versions = dataset["prompt_versions"]
    res = evaluate_ci_gate(versions[args.baseline], versions[args.candidate], policy)
    print(json.dumps(res.model_dump(), indent=2))
    return 0 if res.passed else 1


def cmd_replay(args: argparse.Namespace) -> int:
    agent = TaskFlowObsAgent()
    if args.scenario == "chat":
        res = agent.run_chat_turn("Summarize refund eligibility")
    elif args.scenario == "rag":
        res = agent.run_rag_query("What is the refund turnaround?")
    else:
        res = agent.run_mcp_inventory_agent("SKU-404")
    print(json.dumps(res.model_dump(), indent=2))
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(prog="taskflow-obs", description="TaskFlow Observability CLI")
    sub = parser.add_subparsers(dest="command", required=True)

    p_assert = sub.add_parser("assert-trace", help="Run trace assertions against an OTLP/JSON file")
    p_assert.add_argument("--file", required=True)
    p_assert.add_argument("--min-score", type=float, default=0.45)
    p_assert.add_argument("--max-tools", type=int, default=3)
    p_assert.add_argument("--max-tokens", type=int, default=12000)
    p_assert.set_defaults(func=cmd_assert_trace)

    p_r3 = sub.add_parser("audit-r3", help="Audit an OTLP/JSON file for PII/secrets and tenant isolation")
    p_r3.add_argument("--file", required=True)
    p_r3.add_argument("--tenant", required=True)
    p_r3.add_argument("--no-redact", dest="redact", action="store_false")
    p_r3.set_defaults(func=cmd_audit_r3, redact=True)

    p_gate = sub.add_parser("check-ci-gate", help="Evaluate prompt candidate against CI faithfulness/cost policy")
    p_gate.add_argument("--dataset", default="fixtures/datasets/langfuse_regression_baseline.json")
    p_gate.add_argument("--policy", default="fixtures/policies/ci_eval_policy.json")
    p_gate.add_argument("--baseline", default="v1")
    p_gate.add_argument("--candidate", default="v2_healthy")
    p_gate.set_defaults(func=cmd_check_ci_gate)

    p_rep = sub.add_parser("replay", help="Execute a deterministic local scenario and print OTel spans")
    p_rep.add_argument("--scenario", choices=["chat", "rag", "mcp"], default="chat")
    p_rep.set_defaults(func=cmd_replay)

    args = parser.parse_args()
    try:
        return args.func(args)
    except AssertionError as exc:
        print(f"FAIL: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
