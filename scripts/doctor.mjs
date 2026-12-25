#!/usr/bin/env node
/**
 * Preflight environment check for TaskFlow Observability Sandbox (Node / TypeScript stack).
 */
import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SANDBOX_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const failures = [];
const warnings = [];

console.log("TaskFlow Observability Sandbox Doctor (Node/TypeScript)");
console.log("=".repeat(54));

const major = Number(process.versions.node.split(".")[0]);
if (major >= 22) {
  console.log(`[PASS] Node.js >= 22: ${process.version}`);
} else {
  console.log(`[FAIL] Node.js >= 22 required (found ${process.version})`);
  failures.push("Upgrade Node.js to >= 22.");
}

for (const pkg of ["@opentelemetry/api", "@opentelemetry/sdk-trace", "zod", "vitest", "typescript"]) {
  const pkgJson = join(SANDBOX_ROOT, "node_modules", ...pkg.split("/"), "package.json");
  if (existsSync(pkgJson)) {
    const meta = JSON.parse(readFileSync(pkgJson, "utf8"));
    console.log(`[PASS] Required package ${pkg}: ${meta.version}`);
  } else {
    console.log(`[FAIL] Missing npm package ${pkg} (run: npm install)`);
    failures.push(`Missing npm package ${pkg}`);
  }
}

const tracePath = join(SANDBOX_ROOT, "fixtures", "traces", "healthy_chat_otlp.json");
const policyPath = join(SANDBOX_ROOT, "fixtures", "policies", "ci_eval_policy.json");
if (existsSync(tracePath) && existsSync(policyPath)) {
  console.log("[PASS] Protected OTLP trace and CI policy fixtures present");
} else {
  console.log("[FAIL] Missing required fixture files under fixtures/");
  failures.push("Missing fixtures/traces/healthy_chat_otlp.json or fixtures/policies/ci_eval_policy.json");
}

for (const cli of ["python3", "git", "docker"]) {
  const probe = spawnSync(cli, ["--version"], { encoding: "utf8" });
  if (probe.status === 0) {
    console.log(`[PASS] Optional CLI \`${cli}\`: ${probe.stdout.trim()}`);
  } else {
    const msg = `Optional CLI \`${cli}\` not found on PATH`;
    console.log(`[WARN] ${msg}`);
    warnings.push(msg);
  }
}

if (!process.env.TASKFLOW_OBS_API_KEY) {
  const msg = "TASKFLOW_OBS_API_KEY not set (optional: offline OTel SDK & OTLP fixtures run without keys)";
  console.log(`[WARN] ${msg}`);
  warnings.push(msg);
}

if (process.env.TASKFLOW_OBS_FAULT_MODE) {
  const msg = `TASKFLOW_OBS_FAULT_MODE=${process.env.TASKFLOW_OBS_FAULT_MODE} is set; unset before clean runs`;
  console.log(`[WARN] ${msg}`);
  warnings.push(msg);
}

console.log("-".repeat(54));
if (failures.length > 0) {
  console.log(`Doctor failed (${failures.length} required error(s)): ${failures.join("; ")}`);
  process.exit(1);
}
console.log(`Doctor ready (${warnings.length} optional warning(s)).`);
