import { context, trace } from "@opentelemetry/api";
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace";
import { injectMcpMetaTraceparent } from "./otelConventions.js";
import { type SpanRecord, spansFromOtelSdk } from "./traceAssertions.js";

export function activeFaultMode(): string {
  return (process.env.TASKFLOW_OBS_FAULT_MODE ?? "").trim();
}

export interface AgentRunResult {
  httpStatus: number;
  answer: string;
  tenantId: string;
  conversationId: string;
  spans: SpanRecord[];
  mcpMeta?: Record<string, unknown>;
}

export class TaskFlowObsAgent {
  constructor(
    public readonly serviceName = "taskflow-support-agent",
    public readonly tenantId = "tenant-acme",
  ) {}

  private newTracer() {
    const exporter = new InMemorySpanExporter();
    const provider = new TracerProvider({
      spanProcessors: [new SimpleSpanProcessor({ exporter })],
    });
    return {
      exporter,
      provider,
      tracer: provider.getTracer("taskflow_obs", "1.0.0"),
    };
  }

  private async collectAndShutdown(provider: TracerProvider, exporter: InMemorySpanExporter): Promise<SpanRecord[]> {
    await provider.forceFlush();
    const collected = spansFromOtelSdk(exporter.getFinishedSpans());
    await provider.shutdown();
    return collected;
  }

  async runChatTurn(prompt: string, conversationId = "conv-local-001", maxTokens = 512): Promise<AgentRunResult> {
    const fault = activeFaultMode();
    const { exporter, provider, tracer } = this.newTracer();

    const root = tracer.startSpan("invoke_agent taskflow-support");
    root.setAttributes({
      "service.name": this.serviceName,
      "gen_ai.operation.name": "invoke_agent",
      "gen_ai.provider.name": "mock-openai",
      "gen_ai.conversation.id": conversationId,
      "tenant.id": this.tenantId,
      "http.response.status_code": 200,
    });

    const parentCtx = trace.setSpan(context.active(), root);
    const chatSpan = tracer.startSpan("chat gpt-4o-mini", undefined, parentCtx);
    chatSpan.setAttribute("gen_ai.operation.name", "chat");
    if (fault !== "missing-otel-attrs") {
      chatSpan.setAttribute("gen_ai.provider.name", "mock-openai");
      chatSpan.setAttribute("gen_ai.usage.input_tokens", 512);
      chatSpan.setAttribute("gen_ai.response.time_to_first_chunk", fault === "ttft-context-saturation" ? 4.2 : 0.34);
    }
    chatSpan.setAttribute("gen_ai.request.model", "gpt-4o-mini");
    chatSpan.setAttribute("gen_ai.request.max_tokens", fault === "max-tokens-truncation" ? 64 : maxTokens);

    let answer: string;
    if (fault === "max-tokens-truncation") {
      chatSpan.setAttribute("gen_ai.usage.output_tokens", 64);
      chatSpan.setAttribute("gen_ai.response.finish_reasons", ["length"]);
      answer = '{"summary":"Your invoice #8812 qualifies for a partial';
    } else if (fault === "ttft-context-saturation") {
      chatSpan.setAttribute("gen_ai.usage.input_tokens", 121000);
      chatSpan.setAttribute("gen_ai.usage.output_tokens", 140);
      chatSpan.setAttribute("gen_ai.response.finish_reasons", ["stop"]);
      chatSpan.setAttribute("taskflow.context.window_tokens", 128000);
      chatSpan.setAttribute("taskflow.context.saturation_ratio", 0.945);
      answer = '{"summary":"Processed with saturated context window."}';
    } else {
      chatSpan.setAttribute("gen_ai.usage.output_tokens", 142);
      chatSpan.setAttribute("gen_ai.response.finish_reasons", ["stop"]);
      chatSpan.setAttribute("taskflow.context.window_tokens", 128000);
      chatSpan.setAttribute("taskflow.context.saturation_ratio", 0.005);
      answer = JSON.stringify({ summary: `Handled prompt: ${prompt.slice(0, 40)}`, status: "ok" });
    }

    chatSpan.end();
    root.end();
    const spans = await this.collectAndShutdown(provider, exporter);

    return {
      httpStatus: 200,
      answer,
      tenantId: this.tenantId,
      conversationId,
      spans,
    };
  }

  async runRagQuery(query: string, conversationId = "conv-rag-001"): Promise<AgentRunResult> {
    const fault = activeFaultMode();
    const { exporter, provider, tracer } = this.newTracer();

    const root = tracer.startSpan("invoke_agent taskflow-rag");
    root.setAttributes({
      "service.name": this.serviceName,
      "gen_ai.operation.name": "invoke_agent",
      "gen_ai.provider.name": "mock-openai",
      "gen_ai.conversation.id": conversationId,
      "tenant.id": this.tenantId,
      "http.response.status_code": 200,
    });
    const parentCtx = trace.setSpan(context.active(), root);

    const emb = tracer.startSpan("embeddings text-embedding-3-small", undefined, parentCtx);
    emb.setAttributes({
      "gen_ai.operation.name": "embeddings",
      "gen_ai.provider.name": "mock-openai",
      "gen_ai.request.model": "text-embedding-3-small",
      "gen_ai.usage.input_tokens": 36,
    });
    emb.end();

    const docs =
      fault === "rag-low-score-hallucination"
        ? [
            { id: "kb-archive-19", score: 0.38 },
            { id: "kb-faq-44", score: 0.29 },
          ]
        : [
            { id: "kb-refund-01", score: 0.88 },
            { id: "kb-sla-02", score: 0.79 },
          ];
    const ret = tracer.startSpan("retrieval taskflow-kb", undefined, parentCtx);
    ret.setAttributes({
      "gen_ai.operation.name": "retrieval",
      "gen_ai.retrieval.top_k": 3,
      "taskflow.retrieval.top_score": Math.max(...docs.map((d) => d.score)),
      "taskflow.retrieval.min_score": Math.min(...docs.map((d) => d.score)),
      "gen_ai.retrieval.documents": JSON.stringify(docs),
    });
    ret.end();

    const chatSpan = tracer.startSpan("chat gpt-4o-mini", undefined, parentCtx);
    chatSpan.setAttributes({
      "gen_ai.operation.name": "chat",
      "gen_ai.provider.name": "mock-openai",
      "gen_ai.request.model": "gpt-4o-mini",
      "gen_ai.usage.input_tokens": 640,
      "gen_ai.usage.output_tokens": 118,
      "gen_ai.response.time_to_first_chunk": 0.38,
      "gen_ai.response.finish_reasons": ["stop"],
      "taskflow.eval.faithfulness": fault === "rag-low-score-hallucination" ? 0.31 : 0.94,
    });
    chatSpan.end();
    root.end();
    const spans = await this.collectAndShutdown(provider, exporter);

    const answer =
      fault === "rag-low-score-hallucination"
        ? "Refunds take 45 business days unconditionally."
        : `Based on kb-refund-01 for '${query}', refunds process in 5 business days.`;

    return {
      httpStatus: 200,
      answer,
      tenantId: this.tenantId,
      conversationId,
      spans,
    };
  }

  async runMcpInventoryAgent(sku = "SKU-404", conversationId = "conv-mcp-001"): Promise<AgentRunResult> {
    const fault = activeFaultMode();
    const { exporter, provider, tracer } = this.newTracer();
    const callCount = fault === "mcp-runaway-loop" ? 6 : 1;
    const tokensPerCall = fault === "mcp-runaway-loop" ? 7534 : 820;

    const root = tracer.startSpan("invoke_agent taskflow-inventory-agent");
    root.setAttributes({
      "service.name": this.serviceName,
      "gen_ai.operation.name": "invoke_agent",
      "gen_ai.provider.name": "mock-openai",
      "gen_ai.conversation.id": conversationId,
      "mcp.protocol.version": "2025-11-25",
      "mcp.session.id": "mcp-sess-991",
      "gen_ai.usage.input_tokens": callCount * tokensPerCall,
      "gen_ai.usage.output_tokens": 120 * callCount,
      "http.response.status_code": 200,
    });

    const ctx = root.spanContext();
    const mcpParams = injectMcpMetaTraceparent(
      { name: "search_inventory", arguments: { sku } },
      ctx.traceId,
      ctx.spanId,
    );
    const parentCtx = trace.setSpan(context.active(), root);

    for (let idx = 0; idx < callCount; idx += 1) {
      const toolSpan = tracer.startSpan("tools/call search_inventory", undefined, parentCtx);
      toolSpan.setAttributes({
        "gen_ai.operation.name": "execute_tool",
        "gen_ai.tool.name": "search_inventory",
        "mcp.method.name": "tools/call",
        "mcp.session.id": "mcp-sess-991",
        "taskflow.tool.iteration": idx + 1,
        "gen_ai.usage.input_tokens": tokensPerCall,
      });
      toolSpan.end();
    }

    root.end();
    const spans = await this.collectAndShutdown(provider, exporter);

    return {
      httpStatus: 200,
      answer: `Inventory check complete for ${sku} (${callCount} tool call(s)).`,
      tenantId: this.tenantId,
      conversationId,
      spans,
      mcpMeta: mcpParams._meta as Record<string, unknown>,
    };
  }
}
