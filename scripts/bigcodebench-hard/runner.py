#!/usr/bin/env python3
"""Grader wrapper for BigCodeBench-Hard tasks.

Called by scripts/agent-quality-benchmark.py after the agent exits, with
_hidden_tests/ containing test_cases.py (the canonical BigCodeBench tests) and
the workspace containing solution.py. Uses BigCodeBench's own untrusted_check()
so timeout, resource guard, and special-oracle semantics match the official
evaluator; exit 0 iff the official status is PASS.
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path

try:  # ensure urllib/requests inside the graded code can verify TLS
    import certifi

    _ca = certifi.where()
    os.environ.setdefault("SSL_CERT_FILE", _ca)
    os.environ.setdefault("REQUESTS_CA_BUNDLE", _ca)
except Exception:
    pass

from bigcodebench.eval import PASS, untrusted_check


def main() -> int:
    ws = Path.cwd()
    solution_path = ws / "solution.py"
    test_path = ws / "_hidden_tests" / "test_cases.py"
    if not solution_path.exists():
        print(json.dumps({"status": "fail", "details": {"ALL": "solution.py missing"}}))
        return 1
    if not test_path.exists():
        print(json.dumps({"status": "fail", "details": {"ALL": "test_cases.py missing"}}))
        return 1

    status, details = untrusted_check(
        solution_path.read_text(),
        test_path.read_text(),
        "task_func",
        max_as_limit=30 * 1024,
        max_data_limit=30 * 1024,
        max_stack_limit=10,
        min_time_limit=1,
        gt_time_limit=20,
    )
    print(json.dumps({"status": status, "details": details}, default=str))
    return 0 if status == PASS else 1


if __name__ == "__main__":
    raise SystemExit(main())
