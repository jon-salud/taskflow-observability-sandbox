import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { normalizeSpanAttributes, parseTraceparent } from "../src/otelConventions.js";
import { TaskFlowObsAgent } from "../src/taskflowAgent.js";
import { assertSpanCoverage } from "../src/traceAssertions.js";

const FIXTURES = resolve(import.meta.dirname, "../../fixtures/traces");

describe("02 OTel GenAI stacks & context propagation", () => {
  it("enforces required OTel GenAI chat attributes", async () => {
    const agent = new TaskFlowObsAgent();
    const res = await agent.runChatTurn("Check SLA status");
    assertSpanCoverage(res.spans);
  });

  it("normalizes OpenInference and OpenLIT spans and validates W3C traceparent", () => {
    const oi = JSON.parse(readFileSync(resolve(FIXTURES, "openinference_sample.json"), "utf8"));
    const oiLlm = normalizeSpanAttributes(oi.spans[1].attributes);
    expect(oiLlm["gen_ai.operation.name"]).toBe("chat");
    expect(oiLlm["gen_ai.provider.name"]).toBe("openai");
    expect(oiLlm["gen_ai.request.model"]).toBe("gpt-4o-mini");

    const ol = JSON.parse(readFileSync(resolve(FIXTURES, "openlit_sample.json"), "utf8"));
    const olChat = normalizeSpanAttributes(ol.spans[0].attributes);
    expect(olChat["gen_ai.provider.name"]).toBe("openai");

    const parsed = parseTraceparent("00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01");
    expect(parsed.flags).toBe("01");
  });
});
