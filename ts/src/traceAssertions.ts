import { readFileSync } from "node:fs";
import type { ReadableSpan } from "@opentelemetry/sdk-trace";
import { z } from "zod";
import {
  REQUIRED_CHAT_ATTRIBUTES,
  normalizeSpanAttributes,
  parseTraceparent,
} from "./otelConventions.js";

export const SpanRecordSchema = z.object({
  traceId: z.string(),
  spanId: z.string(),
  parentSpanId: z.string().nullable().default(null),
  name: z.string(),
  kind: z.number().int().default(1),
  statusCode: z.number().int().default(1),
  attributes: z.record(z.string(), z.unknown()).default({}),
});

export type SpanRecord = z.infer<typeof SpanRecordSchema>;

interface OtlpAttrValue {
  stringValue?: string;
  intValue?: string | number;
  doubleValue?: number;
  boolValue?: boolean;
  arrayValue?: { values?: OtlpAttrValue[] };
}

function decodeOtlpValue(val: OtlpAttrValue): unknown {
  if ("stringValue" in val) return val.stringValue;
  if ("intValue" in val) return Number(val.intValue);
  if ("doubleValue" in val) return Number(val.doubleValue);
  if ("boolValue" in val) return Boolean(val.boolValue);
  if ("arrayValue" in val) return (val.arrayValue?.values ?? []).map(decodeOtlpValue);
  return val;
}

export function loadOtlpJsonSpans(filePath: string): SpanRecord[] {
  const payload = JSON.parse(readFileSync(filePath, "utf8")) as {
    resourceSpans?: Array<{
      resource?: { attributes?: Array<{ key: string; value: OtlpAttrValue }> };
      scopeSpans?: Array<{
        spans?: Array<{
          traceId: string;
          spanId: string;
          parentSpanId?: string;
          name: string;
          kind?: number;
          status?: { code?: number };
          attributes?: Array<{ key: string; value: OtlpAttrValue }>;
        }>;
      }>;
    }>;
  };

  const records: SpanRecord[] = [];
  for (const resSpan of payload.resourceSpans ?? []) {
    const resAttrs: Record<string, unknown> = {};
    for (const attr of resSpan.resource?.attributes ?? []) {
      resAttrs[attr.key] = decodeOtlpValue(attr.value);
    }
    for (const scopeSpan of resSpan.scopeSpans ?? []) {
      for (const raw of scopeSpan.spans ?? []) {
        const attrs: Record<string, unknown> = { ...resAttrs };
        for (const attr of raw.attributes ?? []) {
          attrs[attr.key] = decodeOtlpValue(attr.value);
        }
        records.push(
          SpanRecordSchema.parse({
            traceId: raw.traceId,
            spanId: raw.spanId,
            parentSpanId: raw.parentSpanId ?? null,
            name: raw.name,
            kind: raw.kind ?? 1,
            statusCode: raw.status?.code ?? 1,
            attributes: normalizeSpanAttributes(attrs),
          }),
        );
      }
    }
  }
  return records;
}

export function spansFromOtelSdk(spans: readonly ReadableSpan[]): SpanRecord[] {
  return spans.map((span) => {
    const ctx = span.spanContext();
    const attrs: Record<string, unknown> = {
      ...(span.resource?.attributes ?? {}),
      ...(span.attributes ?? {}),
    };
    return SpanRecordSchema.parse({
      traceId: ctx.traceId,
      spanId: ctx.spanId,
      parentSpanId: span.parentSpanContext?.spanId ?? null,
      name: span.name,
      kind: Number(span.kind),
      statusCode: span.status.code === 2 ? 2 : 1,
      attributes: normalizeSpanAttributes(attrs),
    });
  });
}

export function assertTraceTreeValid(spans: readonly SpanRecord[]): void {
  if (spans.length === 0) throw new Error("Trace contains zero spans");
  const traceIds = new Set(spans.map((s) => s.traceId));
  if (traceIds.size !== 1) {
    throw new Error(`Expected 1 traceId across span tree, found ${[...traceIds].join(", ")}`);
  }
  const spanIds = new Set(spans.map((s) => s.spanId));
  const roots = spans.filter((s) => s.parentSpanId === null);
  if (roots.length === 0) throw new Error("Trace tree is missing a root span (parentSpanId === null)");
  const orphans = spans.filter((s) => s.parentSpanId !== null && !spanIds.has(s.parentSpanId));
  if (orphans.length > 0) {
    throw new Error(`Orphan spans missing parent in trace: ${orphans.map((o) => o.spanId).join(", ")}`);
  }
}

export function assertNoTruncation(spans: readonly SpanRecord[]): void {
  const chatSpans = spans.filter((s) => s.attributes["gen_ai.operation.name"] === "chat");
  if (chatSpans.length === 0) throw new Error("No `chat` span found in trace");
  for (const span of chatSpans) {
    const reasons = (span.attributes["gen_ai.response.finish_reasons"] as string[] | undefined) ?? [];
    if (reasons.includes("length")) {
      throw new Error(
        `Silent truncation on span ${span.spanId}: finish_reasons=${JSON.stringify(reasons)} despite HTTP 200`,
      );
    }
  }
}

export function assertSpanCoverage(spans: readonly SpanRecord[]): void {
  const chatSpans = spans.filter((s) => s.attributes["gen_ai.operation.name"] === "chat");
  if (chatSpans.length === 0) throw new Error("Expected at least one `chat` span");
  for (const span of chatSpans) {
    const missing = REQUIRED_CHAT_ATTRIBUTES.filter((k) => !(k in span.attributes));
    if (missing.length > 0) {
      throw new Error(`Chat span ${span.spanId} missing required OTel GenAI attributes: ${missing.join(", ")}`);
    }
  }
}

export function assertRagRetrievalQuality(
  spans: readonly SpanRecord[],
  minChunkScore = 0.45,
  minFaithfulness = 0.85,
): void {
  const retrievalSpans = spans.filter((s) => s.attributes["gen_ai.operation.name"] === "retrieval");
  if (retrievalSpans.length === 0) throw new Error("Expected at least one `retrieval` span for RAG pipeline");
  for (const rspan of retrievalSpans) {
    const topScore = Number(rspan.attributes["taskflow.retrieval.top_score"] ?? 0);
    if (topScore < minChunkScore) {
      throw new Error(
        `Retrieval failure on ${rspan.spanId}: top_score=${topScore.toFixed(2)} < ${minChunkScore.toFixed(2)}`,
      );
    }
  }
  for (const cspan of spans.filter((s) => s.attributes["gen_ai.operation.name"] === "chat")) {
    const faith = cspan.attributes["taskflow.eval.faithfulness"];
    if (faith !== undefined && Number(faith) < minFaithfulness) {
      throw new Error(`Generation faithfulness ${String(faith)} < ${minFaithfulness}`);
    }
  }
}

export function assertTokenAndToolBudget(
  spans: readonly SpanRecord[],
  maxToolCalls = 3,
  maxInputTokens = 12000,
  mcpMeta?: Record<string, unknown>,
): void {
  const toolSpans = spans.filter((s) => s.attributes["gen_ai.operation.name"] === "execute_tool");
  if (toolSpans.length > maxToolCalls) {
    throw new Error(
      `Runaway tool loop: ${toolSpans.length} execute_tool calls exceeds max_tool_calls=${maxToolCalls}`,
    );
  }
  const rootTokens = Math.max(0, ...spans.map((s) => Number(s.attributes["gen_ai.usage.input_tokens"] ?? 0)));
  const sumToolTokens = toolSpans.reduce(
    (acc, s) => acc + Number(s.attributes["gen_ai.usage.input_tokens"] ?? 0),
    0,
  );
  const observed = Math.max(rootTokens, sumToolTokens);
  if (observed > maxInputTokens) {
    throw new Error(`Token budget exceeded: ${observed} input_tokens > max_input_tokens=${maxInputTokens}`);
  }
  if (mcpMeta !== undefined) {
    if (!("traceparent" in mcpMeta)) {
      throw new Error("MCP _meta missing W3C traceparent propagation key");
    }
    parseTraceparent(String(mcpMeta.traceparent));
  }
}
