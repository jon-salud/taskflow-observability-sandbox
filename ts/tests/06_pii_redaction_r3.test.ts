import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { auditTraceSecurity, redactSpanAttributes } from "../src/redactionR3.js";
import { loadOtlpJsonSpans, type SpanRecord } from "../src/traceAssertions.js";

const FIXTURES = resolve(import.meta.dirname, "../../fixtures/traces");

describe("06 R3 PII/secret redaction & cross-tenant telemetry isolation", () => {
  it("scrubs secrets fail-closed and rejects non-fail_closed errorMode", () => {
    const raw = {
      "gen_ai.operation.name": "chat",
      "gen_ai.input.messages": "Contact alice.chen@example.com with Bearer tok_synthetic_998877665544",
      "gen_ai.tool.call.arguments": '{"apiKey":"sk-test-SYNTHETIC0000001234"}',
    };
    const clean = redactSpanAttributes(raw);
    expect(String(clean["gen_ai.input.messages"])).not.toContain("alice.chen@example.com");
    expect(String(clean["gen_ai.input.messages"])).not.toContain("tok_synthetic_998877665544");
    expect(String(clean["gen_ai.tool.call.arguments"])).not.toContain("sk-test-SYNTHETIC0000001234");
    expect(() => redactSpanAttributes(raw, "ignore")).toThrow(/fail_closed/);
  });

  it("passes clean tenant trace and catches cross-tenant + PII leak fixture", () => {
    const cleanSpan: SpanRecord = {
      traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
      spanId: "00f067aa0ba902b7",
      parentSpanId: null,
      name: "chat gpt-4o-mini",
      kind: 3,
      statusCode: 1,
      attributes: {
        "gen_ai.operation.name": "chat",
        "tenant.id": "tenant-acme",
        "gen_ai.input.messages": "Customer alice.chen@example.com asked about invoice #8812",
        "taskflow.retrieval.chunk_tenants": ["tenant-acme"],
      },
    };
    const audit = auditTraceSecurity([cleanSpan], "tenant-acme");
    expect(audit.passed).toBe(true);

    const leaky = loadOtlpJsonSpans(resolve(FIXTURES, "r3_leaky_pii_tenant_otlp.json"));
    const leakyAudit = auditTraceSecurity(leaky, "tenant-beta", false);
    expect(leakyAudit.passed).toBe(false);
    expect(leakyAudit.findings.some((f) => f.includes("Cross-tenant chunks"))).toBe(true);
    expect(leakyAudit.findings.some((f) => f.includes("Unredacted"))).toBe(true);
  });
});
