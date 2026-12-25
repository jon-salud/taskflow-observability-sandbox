import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { TaskFlowObsAgent } from "../src/taskflowAgent.js";
import {
  assertRagRetrievalQuality,
  assertTraceTreeValid,
  loadOtlpJsonSpans,
} from "../src/traceAssertions.js";

const FIXTURES = resolve(import.meta.dirname, "../../fixtures/traces");

describe("03 RAG retrieval vs generation fault isolation", () => {
  it("passes retrieval score and faithfulness on healthy RAG run", async () => {
    const agent = new TaskFlowObsAgent();
    const res = await agent.runRagQuery("What is the refund turnaround?");
    assertTraceTreeValid(res.spans);
    assertRagRetrievalQuality(res.spans, 0.45, 0.85);
  });

  it("isolates low-score chunk retrieval (<0.45) in recorded OTLP fixture", () => {
    const broken = loadOtlpJsonSpans(resolve(FIXTURES, "broken_rag_low_score_otlp.json"));
    expect(() => assertRagRetrievalQuality(broken, 0.45)).toThrow(/top_score=0\.38 < 0\.45/);
  });
});
