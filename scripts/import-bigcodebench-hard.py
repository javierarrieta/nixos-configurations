#!/usr/bin/env python3
"""Materialize the pinned BigCodeBench-Hard suite in agent-quality-benchmark layout.

The dataset is fetched from HuggingFace at a pinned revision and verified against
the expected content hash. Prompts, tests, and reference solutions come from the
dataset unchanged except for the small wrapper files needed by the quality
harness (solution.py entry point, grader runner, meta.json).

Usage:
  python3 scripts/import-bigcodebench-hard.py
  python3 scripts/import-bigcodebench-hard.py --out /path/to/tasks --force
  python3 scripts/import-bigcodebench-hard.py --variant complete
"""

from __future__ import annotations

import argparse
import hashlib
import json
import shutil
import sys
import time
import warnings
import urllib.parse
import urllib.request
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
RUNNER_PATH = SCRIPT_DIR / "bigcodebench-hard" / "runner.py"
DEFAULT_OUT = Path.home() / ".cache" / "qbench" / "quality-tasks-bcb-hard"

DATASET = "bigcode/bigcodebench-hard"
DATASET_CONFIG = "default"
DATASET_SPLIT = "v0.1.4"
DATASET_REVISION = "298d2cc7b96612e15e47313c3603ee124cee0c1f"
EXPECTED_TASKS = 148
# sha256 over the dataset rows sorted by task_id, canonical JSON.
EXPECTED_ROWS_SHA256 = "7cb9bc52ecb938d3f42816ea8bbd367e8e614697c8bc75b30c7ba7c990dc21aa"

HF_API = f"https://huggingface.co/api/datasets/{DATASET}"
HF_ROWS = "https://datasets-server.huggingface.co/rows"


def fetch_json(url: str, retries: int = 4) -> dict:
    last_exc: Exception | None = None
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "qbench-bcb-importer/1"})
            with urllib.request.urlopen(req, timeout=60) as resp:
                return json.loads(resp.read())
        except Exception as exc:  # network hiccups: retry with backoff
            last_exc = exc
            if attempt + 1 < retries:
                time.sleep(2 * (attempt + 1))
    raise SystemExit(f"failed to fetch {url}: {last_exc}")


def fetch_rows() -> list[dict]:
    info = fetch_json(HF_API)
    if info.get("sha") != DATASET_REVISION:
        raise SystemExit(
            f"dataset revision changed: expected {DATASET_REVISION}, got {info.get('sha')}; "
            "refusing to materialize unpinned data"
        )
    rows: list[dict] = []
    offset = 0
    total = None
    while True:
        query = urllib.parse.urlencode(
            {
                "dataset": DATASET,
                "config": DATASET_CONFIG,
                "split": DATASET_SPLIT,
                "offset": offset,
                "length": 100,
            }
        )
        page = fetch_json(f"{HF_ROWS}?{query}")
        if "rows" not in page:
            raise SystemExit(f"dataset-server error: {page}")
        if total is None:
            total = page.get("num_rows_total")
        rows.extend(item["row"] for item in page["rows"])
        if total is None or len(rows) >= int(total):
            break
        if not page["rows"]:
            raise SystemExit("dataset-server returned an empty page before num_rows_total")
        offset += len(page["rows"])
    if len(rows) != EXPECTED_TASKS:
        raise SystemExit(f"expected {EXPECTED_TASKS} rows, got {len(rows)}")
    rows.sort(key=lambda r: int(r["task_id"].rsplit("/", 1)[1]))
    task_ids = [r["task_id"] for r in rows]
    if len(set(task_ids)) != len(task_ids):
        raise SystemExit("duplicate task ids in dataset")
    blob = json.dumps(rows, sort_keys=True, separators=(",", ":")).encode()
    digest = hashlib.sha256(blob).hexdigest()
    if digest != EXPECTED_ROWS_SHA256:
        raise SystemExit(
            f"dataset content hash mismatch: expected {EXPECTED_ROWS_SHA256}, got {digest}"
        )
    return rows


def sha256_text(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()


def task_dir_name(task_id: str) -> str:
    return f"bcb-{task_id.rsplit('/', 1)[1]}"


def normalize_exclusion(value: str) -> str:
    value = value.strip()
    if not value:
        return ""
    if value.startswith("BigCodeBench/"):
        return task_dir_name(value)
    if value.isdigit():
        return f"bcb-{value}"
    return value


def build_task(row: dict, variant: str, runner_text: str) -> tuple[str, dict[str, str]]:
    task_id = row["task_id"]
    entry_point = row["entry_point"]
    test_code = row["test"]
    complete_prompt = row["complete_prompt"].rstrip("\n")
    canonical = row["canonical_solution"]
    reference = complete_prompt + "\n" + canonical
    if not reference.endswith("\n"):
        reference += "\n"
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", SyntaxWarning)
        compile(reference, f"{task_id}.solution.py", "exec")
    if f"def {entry_point}" not in reference:
        raise SystemExit(f"{task_id}: reference does not define {entry_point}")

    if variant == "instruct":
        prompt = (
            row["instruct_prompt"].rstrip()
            + "\n\nPlace the complete, self-contained Python implementation in `solution.py`.\n"
        )
        starter = ""
    else:
        prompt = (
            complete_prompt
            + "\n\nComplete the function implementation in `solution.py`.\n"
        )
        starter = complete_prompt + "\n    raise NotImplementedError\n"

    dir_name = task_dir_name(task_id)
    meta = {
        "bcb_task_id": task_id,
        "entry_point": entry_point,
        "prompt_variant": variant,
        "dataset": DATASET,
        "dataset_revision": DATASET_REVISION,
        "dataset_split": DATASET_SPLIT,
        "test_command": "${QBENCH_GRADER_PYTHON:-python3} _hidden_tests/run_grader.py",
        "grade_timeout_s": 300,
        "canonical_test_sha256": sha256_text(test_code),
        "canonical_solution_sha256": sha256_text(canonical),
        "prompt_sha256": sha256_text(prompt),
    }
    files = {
        "prompt.md": prompt,
        "starter/solution.py": starter,
        "reference/solution.py": reference,
        "tests/test_cases.py": test_code,
        "tests/run_grader.py": runner_text,
        "meta.json": json.dumps(meta, indent=2) + "\n",
    }
    return dir_name, files


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", default=str(DEFAULT_OUT), help=f"output task directory (default: {DEFAULT_OUT})")
    parser.add_argument("--variant", choices=("instruct", "complete"), default="instruct")
    parser.add_argument(
        "--exclude",
        default="",
        help="comma-separated task dirs or ids to omit (e.g. bcb-101,BigCodeBench/590)",
    )
    parser.add_argument("--force", action="store_true", help="replace an existing output directory")
    args = parser.parse_args()

    if not RUNNER_PATH.exists():
        raise SystemExit(f"missing grader runner template: {RUNNER_PATH}")
    runner_text = RUNNER_PATH.read_text()
    out = Path(args.out).expanduser()
    if out.exists() and any(out.iterdir()):
        if not args.force:
            raise SystemExit(f"output directory is not empty: {out} (use --force to replace)")
        shutil.rmtree(out)
    out.mkdir(parents=True, exist_ok=True)

    rows = fetch_rows()
    all_dirs = {task_dir_name(row["task_id"]) for row in rows}
    excluded = {normalize_exclusion(v) for v in args.exclude.split(",") if v.strip()}
    unknown = excluded - all_dirs
    if unknown:
        raise SystemExit(f"unknown excluded task(s): {sorted(unknown)}")
    rows = [row for row in rows if task_dir_name(row["task_id"]) not in excluded]
    seen_dirs: set[str] = set()
    for row in rows:
        dir_name, files = build_task(row, args.variant, runner_text)
        if dir_name in seen_dirs:
            raise SystemExit(f"duplicate task directory name: {dir_name}")
        seen_dirs.add(dir_name)
        task_dir = out / dir_name
        for rel, content in files.items():
            path = task_dir / rel
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(content)

    provenance = {
        "dataset": DATASET,
        "config": DATASET_CONFIG,
        "split": DATASET_SPLIT,
        "revision": DATASET_REVISION,
        "prompt_variant": args.variant,
        "dataset_tasks": EXPECTED_TASKS,
        "tasks": len(rows),
        "excluded": sorted(excluded),
        "rows_sha256": EXPECTED_ROWS_SHA256,
        "importer": "scripts/import-bigcodebench-hard.py",
    }
    (out / "provenance.json").write_text(json.dumps(provenance, indent=2) + "\n")
    print(
        f"materialized {len(rows)}/{EXPECTED_TASKS} BigCodeBench-Hard tasks ({args.variant}) in {out} "
        f"[dataset {DATASET}@{DATASET_REVISION[:12]} split {DATASET_SPLIT}; "
        f"excluded={sorted(excluded) or 'none'}]"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
