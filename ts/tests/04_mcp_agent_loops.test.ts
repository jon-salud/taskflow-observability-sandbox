import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { TaskFlowObsAgent } from "../src/taskflowAgent.js";
import {
  assertTokenAndToolBudget,
  assertTraceTreeValid,
  loadOtlpJsonSpans,
} from "../src/traceAssertions.js";

const FIXTURES = resolve(import.meta.dirname, "../../fixtures/traces");

describe("04 MCP client/server tracing & runaway loop budgets", () => {
  it("enforces max tool calls, token budget, and MCP _meta.traceparent", async () => {
    const agent = new TaskFlowObsAgent();
    const res = await agent.runMcpInventoryAgent("SKU-100");
    assertTraceTreeValid(res.spans);
    assertTokenAndToolBudget(res.spans, 3, 12000, res.mcpMeta);
  });

  it("blocks recorded 6x search_inventory runaway MCP loop", () => {
    const broken = loadOtlpJsonSpans(resolve(FIXTURES, "broken_mcp_loop_otlp.json"));
    expect(() => assertTokenAndToolBudget(broken, 3, 12000)).toThrow(/6 execute_tool calls/);
  });
});
