import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  evaluateCIGate,
  evaluateJudgeCalibration,
  exportTraceToLangfuseItem,
} from "../src/evalGates.js";
import { TaskFlowObsAgent } from "../src/taskflowAgent.js";

const FIXTURES = resolve(import.meta.dirname, "../../fixtures");

describe("05 Langfuse dataset export, judge calibration & CI eval gates", () => {
  it("exports trace to Langfuse item and passes 20-item judge calibration", async () => {
    const agent = new TaskFlowObsAgent();
    const run = await agent.runChatTurn("Explain refund SLA");
    const item = exportTraceToLangfuseItem(run.spans, "5 business days", "none");
    expect(item.metadata.model).toBe("gpt-4o-mini");

    const dataset = JSON.parse(readFileSync(resolve(FIXTURES, "datasets/langfuse_regression_baseline.json"), "utf8"));
    const cal = evaluateJudgeCalibration(dataset.judge_calibration_pairs);
    expect(cal.passed).toBe(true);
    expect(cal.weightedKappa).toBeGreaterThanOrEqual(0.7);
  });

  it("passes healthy candidate and rejects faithfulness drop or >20% token spike", () => {
    const dataset = JSON.parse(readFileSync(resolve(FIXTURES, "datasets/langfuse_regression_baseline.json"), "utf8"));
    const policy = JSON.parse(readFileSync(resolve(FIXTURES, "policies/ci_eval_policy.json"), "utf8"));
    const versions = dataset.prompt_versions;

    const healthy = evaluateCIGate(versions.v1, versions.v2_healthy, policy);
    expect(healthy.passed).toBe(true);

    const dropped = evaluateCIGate(versions.v1, versions.v2_faithfulness_drop, policy);
    expect(dropped.passed).toBe(false);
    expect(dropped.reasons.some((r) => r.includes("Faithfulness"))).toBe(true);

    const spiked = evaluateCIGate(versions.v1, versions.v2_token_spike, policy);
    expect(spiked.passed).toBe(false);
    expect(spiked.reasons.some((r) => r.includes("Token cost spike"))).toBe(true);
  });
});
