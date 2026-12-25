import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { exportTraceToLangfuseItem } from "../src/evalGates.js";
import { evaluateAiAlerts, verifyRunbookRegressionCase } from "../src/redactionR3.js";
import { TaskFlowObsAgent } from "../src/taskflowAgent.js";
import { loadOtlpJsonSpans } from "../src/traceAssertions.js";

const FIXTURES = resolve(import.meta.dirname, "../../fixtures");

describe("07 R3 AI alerting, saturation circuit breakers & regression runbooks", () => {
  it("stays quiet on healthy traces and trips circuit breaker on truncation", async () => {
    const policy = JSON.parse(readFileSync(resolve(FIXTURES, "policies/ci_eval_policy.json"), "utf8"));
    const agent = new TaskFlowObsAgent();
    const run = await agent.runChatTurn("Summarize weekly billing tickets");
    const alerts = evaluateAiAlerts(run.spans, policy);
    expect(alerts.circuitBreakerTripped).toBe(false);

    const broken = loadOtlpJsonSpans(resolve(FIXTURES, "traces/broken_max_tokens_otlp.json"));
    const brokenAlerts = evaluateAiAlerts(broken, policy);
    expect(brokenAlerts.circuitBreakerTripped).toBe(true);
  });

  it("enforces monotonic dataset growth in trace-to-regression runbooks", async () => {
    const agent = new TaskFlowObsAgent();
    const run = await agent.runRagQuery("Check refund policy");
    const item = exportTraceToLangfuseItem(run.spans, "5 business days", "low_retrieval");
    verifyRunbookRegressionCase(item, 10, 11);
    expect(() => verifyRunbookRegressionCase(item, 10, 9)).toThrow(/shrank/);
  });
});
