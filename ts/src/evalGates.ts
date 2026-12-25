import { activeFaultMode } from "./taskflowAgent.js";
import type { SpanRecord } from "./traceAssertions.js";

export interface JudgeCalibrationPair {
  id: string;
  human_score: number;
  judge_score: number;
  judge_swapped_score?: number;
}

export interface JudgeCalibrationResult {
  itemCount: number;
  withinOneRatio: number;
  weightedKappa: number;
  positionBiasRate: number;
  passed: boolean;
}

export interface PromptVersionMetrics {
  mean_faithfulness: number;
  mean_total_tokens: number;
}

export interface CIPolicy {
  min_faithfulness: number;
  max_faithfulness_drop: number;
  max_token_cost_spike_ratio: number;
}

export interface CIGateResult {
  passed: boolean;
  faithfulness: number;
  faithfulnessDrop: number;
  tokenCostDeltaRatio: number;
  reasons: string[];
}

export function exportTraceToLangfuseItem(
  spans: readonly SpanRecord[],
  expectedOutput: string,
  failureMode: string,
) {
  if (spans.length === 0) throw new Error("Cannot export empty span list to dataset");
  const root = spans.find((s) => s.parentSpanId === null) ?? spans[0];
  const chat = spans.find((s) => s.attributes["gen_ai.operation.name"] === "chat") ?? root;
  return {
    id: `ds-${root.traceId.slice(0, 12)}`,
    trace_id: root.traceId,
    conversation_id: String(root.attributes["gen_ai.conversation.id"] ?? "unknown"),
    expected_output: expectedOutput,
    metadata: {
      failure_mode: failureMode,
      model: String(chat.attributes["gen_ai.request.model"] ?? "unknown"),
      input_tokens: Number(chat.attributes["gen_ai.usage.input_tokens"] ?? 0),
      output_tokens: Number(chat.attributes["gen_ai.usage.output_tokens"] ?? 0),
      finish_reasons: (chat.attributes["gen_ai.response.finish_reasons"] as string[] | undefined) ?? [],
    },
  };
}

export function weightedCohensKappa(
  y1: readonly number[],
  y2: readonly number[],
  weights: "linear" | "quadratic" = "quadratic",
  minRating = 1,
  maxRating = 5,
): number {
  if (y1.length !== y2.length || y1.length === 0) {
    throw new Error("Rating sequences must be non-empty and equal length");
  }
  const k = maxRating - minRating + 1;
  const n = y1.length;
  const obs = Array.from({ length: k }, () => Array<number>(k).fill(0));
  const hist1 = Array<number>(k).fill(0);
  const hist2 = Array<number>(k).fill(0);

  for (let idx = 0; idx < n; idx += 1) {
    const ia = y1[idx] - minRating;
    const ib = y2[idx] - minRating;
    if (ia < 0 || ia >= k || ib < 0 || ib >= k) {
      throw new Error(`Rating out of range [${minRating}, ${maxRating}]`);
    }
    obs[ia][ib] += 1;
    hist1[ia] += 1;
    hist2[ib] += 1;
  }

  let num = 0;
  let den = 0;
  const span = Math.max(k - 1, 1);
  for (let i = 0; i < k; i += 1) {
    for (let j = 0; j < k; j += 1) {
      const diff = Math.abs(i - j) / span;
      const w = weights === "linear" ? diff : diff * diff;
      const expected = (hist1[i] * hist2[j]) / n;
      num += w * obs[i][j];
      den += w * expected;
    }
  }
  if (den === 0) return num === 0 ? 1 : 0;
  return 1 - num / den;
}

export function evaluateJudgeCalibration(
  pairs: readonly JudgeCalibrationPair[],
  minItems = 20,
  minWithinOne = 0.9,
  minKappa = 0.7,
  maxPositionBias = 0.15,
): JudgeCalibrationResult {
  const effectivePairs =
    activeFaultMode() === "judge-uncalibrated"
      ? pairs.map((p, idx) => ({
          id: p.id,
          human_score: p.human_score,
          judge_score: idx % 2 === 0 ? 5 : 1,
          judge_swapped_score: idx % 2 === 0 ? 1 : 5,
        }))
      : pairs;

  const humans = effectivePairs.map((p) => p.human_score);
  const judges = effectivePairs.map((p) => p.judge_score);
  const swapped = effectivePairs.map((p) => p.judge_swapped_score ?? p.judge_score);

  const withinOne = humans.filter((h, i) => Math.abs(h - judges[i]) <= 1).length / effectivePairs.length;
  const kappa = weightedCohensKappa(humans, judges, "quadratic");
  const biasRate = judges.filter((j, i) => j !== swapped[i]).length / effectivePairs.length;

  return {
    itemCount: effectivePairs.length,
    withinOneRatio: Number(withinOne.toFixed(4)),
    weightedKappa: Number(kappa.toFixed(4)),
    positionBiasRate: Number(biasRate.toFixed(4)),
    passed:
      effectivePairs.length >= minItems &&
      withinOne >= minWithinOne &&
      kappa >= minKappa &&
      biasRate <= maxPositionBias,
  };
}

export function evaluateCIGate(
  baseline: PromptVersionMetrics,
  candidate: PromptVersionMetrics,
  policy: CIPolicy,
): CIGateResult {
  const fault = activeFaultMode();
  let candFaith = candidate.mean_faithfulness;
  let candTokens = candidate.mean_total_tokens;
  if (fault === "faithfulness-drop") candFaith = 0.68;
  else if (fault === "token-cost-spike") candTokens = baseline.mean_total_tokens * 1.28;

  const faithDrop = Math.max(0, baseline.mean_faithfulness - candFaith);
  const costDelta = (candTokens - baseline.mean_total_tokens) / baseline.mean_total_tokens;

  const reasons: string[] = [];
  if (candFaith < policy.min_faithfulness) {
    reasons.push(`Faithfulness ${candFaith.toFixed(2)} < min_faithfulness ${policy.min_faithfulness.toFixed(2)}`);
  }
  if (faithDrop > policy.max_faithfulness_drop) {
    reasons.push(`Faithfulness dropped by ${faithDrop.toFixed(2)} > ${policy.max_faithfulness_drop.toFixed(2)}`);
  }
  if (costDelta > policy.max_token_cost_spike_ratio) {
    reasons.push(
      `Token cost spike ${(costDelta * 100).toFixed(1)}% > ${(policy.max_token_cost_spike_ratio * 100).toFixed(1)}%`,
    );
  }

  return {
    passed: reasons.length === 0,
    faithfulness: Number(candFaith.toFixed(4)),
    faithfulnessDrop: Number(faithDrop.toFixed(4)),
    tokenCostDeltaRatio: Number(costDelta.toFixed(4)),
    reasons,
  };
}
