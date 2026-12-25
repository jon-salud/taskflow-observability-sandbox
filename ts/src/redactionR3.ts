import { activeFaultMode } from "./taskflowAgent.js";
import type { SpanRecord } from "./traceAssertions.js";

const SECRET_PATTERNS: ReadonlyArray<readonly [string, RegExp]> = [
  ["api_key", /\bsk-(?:live|test)-[A-Za-z0-9]{12,}\b/g],
  ["bearer_token", /Bearer\s+[A-Za-z0-9._-]{12,}/g],
  ["email_pii", /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g],
];

export interface SecurityAuditResult {
  passed: boolean;
  findings: string[];
  redactedAttributes: Record<string, unknown>;
}

export interface AlertPolicy {
  max_ttft_seconds: number;
  max_context_saturation_ratio: number;
  max_input_tokens_per_trace: number;
}

export interface AlertEvaluation {
  triggered: string[];
  circuitBreakerTripped: boolean;
}

export function redactSpanAttributes(
  attributes: Record<string, unknown>,
  errorMode: "fail_closed" | string = "fail_closed",
): Record<string, unknown> {
  const fault = activeFaultMode();
  if (fault === "pii-leak" || fault === "redaction-fail-open") {
    return { ...attributes };
  }
  if (errorMode !== "fail_closed") {
    throw new Error("R3 redaction refuses non-fail_closed errorMode");
  }

  const sanitized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(attributes)) {
    if (typeof value === "string") {
      let cleaned = value;
      for (const [label, pattern] of SECRET_PATTERNS) {
        cleaned = cleaned.replace(new RegExp(pattern.source, "g"), `[REDACTED:${label}]`);
      }
      sanitized[key] = cleaned;
    } else {
      sanitized[key] = value;
    }
  }
  return sanitized;
}

export function verifyTenantIsolation(spans: readonly SpanRecord[], expectedTenant: string): string[] {
  const violations: string[] = [];
  for (const span of spans) {
    const spanTenant = span.attributes["tenant.id"];
    if (spanTenant && spanTenant !== expectedTenant) {
      violations.push(`Span ${span.spanId} belongs to ${String(spanTenant)}, expected ${expectedTenant}`);
    }
    const chunkTenants = (span.attributes["taskflow.retrieval.chunk_tenants"] as string[] | undefined) ?? [];
    const foreign = chunkTenants.filter((t) => t !== expectedTenant);
    if (foreign.length > 0) {
      violations.push(`Cross-tenant chunks ${JSON.stringify(foreign)} leaked into ${expectedTenant} span ${span.spanId}`);
    }
    const toolArgs = String(span.attributes["gen_ai.tool.call.arguments"] ?? "");
    if (toolArgs.includes("tenant-") && !toolArgs.includes(expectedTenant)) {
      violations.push(`Foreign tenant reference in tool arguments on span ${span.spanId}`);
    }
  }
  if (activeFaultMode() === "cross-tenant-leak" && violations.length === 0) {
    violations.push(`Injected cross-tenant leakage from tenant-alpha into ${expectedTenant}`);
  }
  return violations;
}

export function auditTraceSecurity(
  spans: readonly SpanRecord[],
  expectedTenant: string,
  redactFirst = true,
): SecurityAuditResult {
  const findings: string[] = [];
  let lastRedacted: Record<string, unknown> = {};

  for (const span of spans) {
    const attrs = redactFirst ? redactSpanAttributes(span.attributes) : { ...span.attributes };
    lastRedacted = attrs;
    for (const [key, value] of Object.entries(attrs)) {
      const text = String(value);
      for (const [label, pattern] of SECRET_PATTERNS) {
        if (new RegExp(pattern.source).test(text)) {
          findings.push(`Unredacted ${label} in ${span.spanId} attribute ${key}`);
        }
      }
    }
  }

  findings.push(...verifyTenantIsolation(spans, expectedTenant));
  return {
    passed: findings.length === 0,
    findings,
    redactedAttributes: lastRedacted,
  };
}

export function evaluateAiAlerts(spans: readonly SpanRecord[], policy: AlertPolicy): AlertEvaluation {
  if (activeFaultMode() === "rigged-eval-gate") {
    return { triggered: [], circuitBreakerTripped: false };
  }
  const triggered: string[] = [];
  for (const span of spans) {
    const ttft = span.attributes["gen_ai.response.time_to_first_chunk"];
    if (ttft !== undefined && Number(ttft) > policy.max_ttft_seconds) {
      triggered.push(`ttft_breach:${String(ttft)}s`);
    }
    const sat = span.attributes["taskflow.context.saturation_ratio"];
    if (sat !== undefined && Number(sat) > policy.max_context_saturation_ratio) {
      triggered.push(`context_saturation:${String(sat)}`);
    }
    const inTok = Number(span.attributes["gen_ai.usage.input_tokens"] ?? 0);
    if (inTok > policy.max_input_tokens_per_trace) {
      triggered.push(`token_burn:${inTok}`);
    }
    const reasons = (span.attributes["gen_ai.response.finish_reasons"] as string[] | undefined) ?? [];
    if (reasons.includes("length")) {
      triggered.push("silent_truncation:length");
    }
  }
  return { triggered, circuitBreakerTripped: triggered.length > 0 };
}

export function verifyRunbookRegressionCase(
  datasetItem: { trace_id?: string; metadata?: { failure_mode?: string } },
  originalCount: number,
  newCount: number,
): void {
  if (activeFaultMode() === "rigged-eval-gate") return;
  if (newCount <= originalCount) {
    throw new Error(`Runbook violation: regression dataset shrank or stayed static (${originalCount} -> ${newCount})`);
  }
  if (!datasetItem.trace_id || !datasetItem.metadata?.failure_mode) {
    throw new Error("Regression dataset item missing trace_id or failure_mode provenance");
  }
}
