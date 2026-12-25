#!/usr/bin/env python3
"""Preflight environment check for TaskFlow Observability Sandbox (Python stack)."""
from __future__ import annotations

import importlib
import json
import os
import shutil
import socket
import sys
from pathlib import Path

SANDBOX_ROOT = Path(__file__).resolve().parent.parent
SRC_DIR = SANDBOX_ROOT / "py" / "src"
if str(SRC_DIR) not in sys.path:
    sys.path.insert(0, str(SRC_DIR))


def main() -> int:
    failures: list[str] = []
    warnings: list[str] = []

    print("TaskFlow Observability Sandbox Doctor (Python)")
    print("=" * 48)

    py_ok = sys.version_info >= (3, 12)
    print(f"[{'PASS' if py_ok else 'FAIL'}] Python >= 3.12: {sys.version.split()[0]}")
    if not py_ok:
        failures.append("Python 3.12 or newer is required.")

    for mod_name, label in [
        ("opentelemetry.sdk.trace", "opentelemetry-sdk"),
        ("pydantic", "Pydantic v2"),
        ("pytest", "pytest runner"),
    ]:
        try:
            mod = importlib.import_module(mod_name)
            ver = getattr(mod, "__version__", "installed")
            print(f"[PASS] Required package {label}: {ver}")
        except Exception as exc:
            print(f"[FAIL] Required package {label}: {exc}")
            failures.append(f"Missing required package {mod_name}. Run: python3 -m pip install -r requirements.txt")

    healthy_trace = SANDBOX_ROOT / "fixtures" / "traces" / "healthy_chat_otlp.json"
    baseline_ds = SANDBOX_ROOT / "fixtures" / "datasets" / "langfuse_regression_baseline.json"
    if healthy_trace.exists() and baseline_ds.exists():
        ds = json.loads(baseline_ds.read_text(encoding="utf-8"))
        print(f"[PASS] Protected fixtures present ({len(ds['judge_calibration_pairs'])} calibration items)")
    else:
        print("[FAIL] Missing protected OTLP or dataset fixtures under fixtures/")
        failures.append("Missing required fixtures under fixtures/")

    try:
        from taskflow_obs import TaskFlowObsAgent, assert_no_truncation, assert_trace_tree_valid

        run = TaskFlowObsAgent().run_chat_turn("Doctor smoke check")
        assert_trace_tree_valid(run.spans)
        assert_no_truncation(run.spans)
        print("[PASS] TaskFlowObsAgent + OTel InMemorySpanExporter smoke check")
    except Exception as exc:
        print(f"[FAIL] taskflow_obs smoke check failed: {exc}")
        failures.append(f"taskflow_obs smoke check failed: {exc}")

    try:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        print(f"[PASS] Loopback bind check (127.0.0.1:{port})")
    except Exception as exc:
        print(f"[WARN] Optional loopback bind unavailable: {exc}")
        warnings.append("Loopback socket unavailable")

    for cli in ("node", "npm", "git", "docker"):
        found = shutil.which(cli)
        if found:
            print(f"[PASS] Optional CLI `{cli}`: {found}")
        else:
            msg = f"Optional CLI `{cli}` not found on PATH (Docker only needed for live UI labs)"
            print(f"[WARN] {msg}")
            warnings.append(msg)

    if not os.environ.get("TASKFLOW_OBS_API_KEY"):
        msg = "TASKFLOW_OBS_API_KEY not set (optional: mock agent + recorded OTLP fixtures run offline)"
        print(f"[WARN] {msg}")
        warnings.append(msg)

    active_fault = os.environ.get("TASKFLOW_OBS_FAULT_MODE", "").strip()
    if active_fault:
        msg = f"TASKFLOW_OBS_FAULT_MODE={active_fault} is set; unset before clean test runs"
        print(f"[WARN] {msg}")
        warnings.append(msg)

    print("-" * 48)
    if failures:
        print(f"Doctor failed ({len(failures)} required error(s)): " + "; ".join(failures))
        return 1
    print(f"Doctor ready ({len(warnings)} optional warning(s)).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
