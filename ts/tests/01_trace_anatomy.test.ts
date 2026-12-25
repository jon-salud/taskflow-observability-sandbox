import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { TaskFlowObsAgent } from "../src/taskflowAgent.js";
import {
  assertNoTruncation,
  assertTraceTreeValid,
  loadOtlpJsonSpans,
} from "../src/traceAssertions.js";

const FIXTURES = resolve(import.meta.dirname, "../../fixtures/traces");

describe("01 trace anatomy & silent truncation", () => {
  it("keeps a valid span tree and stop finish reason on healthy chat", async () => {
    const agent = new TaskFlowObsAgent();
    const res = await agent.runChatTurn("Summarize invoice #8812 refund eligibility");
    expect(res.httpStatus).toBe(200);
    assertTraceTreeValid(res.spans);
    assertNoTruncation(res.spans);
  });

  it("passes healthy OTLP fixture and rejects length-truncated fixture", () => {
    const healthy = loadOtlpJsonSpans(resolve(FIXTURES, "healthy_chat_otlp.json"));
    assertTraceTreeValid(healthy);
    assertNoTruncation(healthy);

    const broken = loadOtlpJsonSpans(resolve(FIXTURES, "broken_max_tokens_otlp.json"));
    assertTraceTreeValid(broken);
    expect(() => assertNoTruncation(broken)).toThrow(/finish_reasons/);
  });
});
