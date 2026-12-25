#!/usr/bin/env node
/**
 * Negative-control verification: proves every fault mode causes targeted tests to fail
 * in both Python (pytest) and TypeScript (vitest).
 */
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SANDBOX_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const FAULT_MATRIX = [
  {
    mode: "max-tokens-truncation",
    pyTest: "py/tests/test_01_trace_anatomy.py",
    tsTest: "ts/tests/01_trace_anatomy.test.ts",
  },
  {
    mode: "missing-otel-attrs",
    pyTest: "py/tests/test_02_stacks_and_propagation.py",
    tsTest: "ts/tests/02_stacks_and_propagation.test.ts",
  },
  {
    mode: "rag-low-score-hallucination",
    pyTest: "py/tests/test_03_rag_debugging.py",
    tsTest: "ts/tests/03_rag_debugging.test.ts",
  },
  {
    mode: "mcp-runaway-loop",
    pyTest: "py/tests/test_04_mcp_agent_loops.py",
    tsTest: "ts/tests/04_mcp_agent_loops.test.ts",
  },
  {
    mode: "faithfulness-drop",
    pyTest: "py/tests/test_05_langfuse_eval_ci_gates.py",
    tsTest: "ts/tests/05_langfuse_eval_ci_gates.test.ts",
  },
  {
    mode: "token-cost-spike",
    pyTest: "py/tests/test_05_langfuse_eval_ci_gates.py",
    tsTest: "ts/tests/05_langfuse_eval_ci_gates.test.ts",
  },
  {
    mode: "judge-uncalibrated",
    pyTest: "py/tests/test_05_langfuse_eval_ci_gates.py",
    tsTest: "ts/tests/05_langfuse_eval_ci_gates.test.ts",
  },
  {
    mode: "pii-leak",
    pyTest: "py/tests/test_06_pii_redaction_r3.py",
    tsTest: "ts/tests/06_pii_redaction_r3.test.ts",
  },
  {
    mode: "cross-tenant-leak",
    pyTest: "py/tests/test_06_pii_redaction_r3.py",
    tsTest: "ts/tests/06_pii_redaction_r3.test.ts",
  },
  {
    mode: "redaction-fail-open",
    pyTest: "py/tests/test_06_pii_redaction_r3.py",
    tsTest: "ts/tests/06_pii_redaction_r3.test.ts",
  },
  {
    mode: "ttft-context-saturation",
    pyTest: "py/tests/test_07_alerting_runbooks_r3.py",
    tsTest: "ts/tests/07_alerting_runbooks_r3.test.ts",
  },
  {
    mode: "rigged-eval-gate",
    pyTest: "py/tests/test_07_alerting_runbooks_r3.py",
    tsTest: "ts/tests/07_alerting_runbooks_r3.test.ts",
  },
];

const pyExec = process.env.PYTHON_BIN || "python3";
let failed = false;

for (const item of FAULT_MATRIX) {
  const env = { ...process.env, TASKFLOW_OBS_FAULT_MODE: item.mode };

  const pyRes = spawnSync(pyExec, ["-m", "pytest", item.pyTest, "-q"], {
    cwd: SANDBOX_ROOT,
    env,
    encoding: "utf8",
  });
  if (pyRes.status === 0) {
    console.error(`[FAIL] Python suite did NOT catch fault mode "${item.mode}" in ${item.pyTest}`);
    failed = true;
  } else {
    console.log(`[PASS] Python caught fault "${item.mode}" (${item.pyTest})`);
  }

  const tsRes = spawnSync("npx", ["vitest", "run", item.tsTest], {
    cwd: SANDBOX_ROOT,
    env,
    encoding: "utf8",
    shell: process.platform === "win32",
  });
  if (tsRes.status === 0) {
    console.error(`[FAIL] TypeScript suite did NOT catch fault mode "${item.mode}" in ${item.tsTest}`);
    failed = true;
  } else {
    console.log(`[PASS] TypeScript caught fault "${item.mode}" (${item.tsTest})`);
  }
}

if (failed) process.exit(1);
console.log(`All ${FAULT_MATRIX.length} fault modes caught by both Python and TypeScript suites.`);
