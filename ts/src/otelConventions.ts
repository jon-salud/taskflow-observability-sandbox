export const GEN_AI_OPERATIONS = new Set([
  "invoke_agent",
  "chat",
  "retrieval",
  "execute_tool",
  "embeddings",
]);

export const REQUIRED_CHAT_ATTRIBUTES = [
  "gen_ai.operation.name",
  "gen_ai.provider.name",
  "gen_ai.request.model",
  "gen_ai.usage.input_tokens",
  "gen_ai.usage.output_tokens",
  "gen_ai.response.finish_reasons",
  "gen_ai.response.time_to_first_chunk",
] as const;

const TRACEPARENT_RE = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;

export interface ParsedTraceparent {
  version: string;
  traceId: string;
  parentId: string;
  flags: string;
}

export function parseTraceparent(header: string): ParsedTraceparent {
  const match = TRACEPARENT_RE.exec(header.trim());
  if (!match) {
    throw new Error(`Invalid W3C traceparent header: ${JSON.stringify(header)}`);
  }
  const [, traceId, parentId, flags] = match;
  if (traceId === "0".repeat(32) || parentId === "0".repeat(16)) {
    throw new Error("W3C traceparent traceId and parentId must be non-zero");
  }
  return { version: "00", traceId, parentId, flags };
}

export function injectMcpMetaTraceparent(
  params: Record<string, unknown>,
  traceId: string,
  spanId: string,
  sampled = true,
): Record<string, unknown> {
  const flags = sampled ? "01" : "00";
  const traceparent = `00-${traceId}-${spanId}-${flags}`;
  parseTraceparent(traceparent);
  const existingMeta = (params._meta as Record<string, unknown> | undefined) ?? {};
  return {
    ...params,
    _meta: {
      ...existingMeta,
      traceparent,
    },
  };
}

export function normalizeSpanAttributes(attrs: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...attrs };

  if (!("gen_ai.provider.name" in out)) {
    if ("gen_ai.system" in out) out["gen_ai.provider.name"] = out["gen_ai.system"];
    else if ("llm.provider" in out) out["gen_ai.provider.name"] = out["llm.provider"];
  }
  if (!("gen_ai.request.model" in out) && "llm.model_name" in out) {
    out["gen_ai.request.model"] = out["llm.model_name"];
  }
  if (!("gen_ai.usage.input_tokens" in out) && "llm.token_count.prompt" in out) {
    out["gen_ai.usage.input_tokens"] = out["llm.token_count.prompt"];
  }
  if (!("gen_ai.usage.output_tokens" in out) && "llm.token_count.completion" in out) {
    out["gen_ai.usage.output_tokens"] = out["llm.token_count.completion"];
  }
  if (!("gen_ai.conversation.id" in out) && "session.id" in out) {
    out["gen_ai.conversation.id"] = out["session.id"];
  }

  if (!("gen_ai.operation.name" in out) && "openinference.span.kind" in out) {
    const kindMap: Record<string, string> = {
      AGENT: "invoke_agent",
      LLM: "chat",
      RETRIEVER: "retrieval",
      TOOL: "execute_tool",
      EMBEDDING: "embeddings",
    };
    const mapped = kindMap[String(out["openinference.span.kind"]).toUpperCase()];
    if (mapped) out["gen_ai.operation.name"] = mapped;
  }

  return out;
}
