#!/usr/bin/env python3
"""Paired A/B quality benchmark for coding-agent runs against an OpenAI endpoint.

Unlike scripts/agent-benchmark.py (latency/throughput only), this measures task
outcomes: it drives the real `pi` CLI in non-interactive mode against a suite of
small tasks with mechanically graded hidden tests, then pairs two arms by
(task, replica) and reports pass@1 with confidence intervals, paired discordant
counts, an exact McNemar p-value, wall-clock time and reasoning tokens.

Because only one halogen profile is loaded on llm01 at a time, each arm is a
separate `run` invocation against the loaded endpoint; `compare` then reads the
two result files. Keep `--thinking` and all other flags identical across arms.

Usage:
  python3 scripts/agent-quality-benchmark.py run \\
      --label qwen4 --model halogen-current --thinking high \\
      --replicas 3 --out /tmp/qbench-qwen4.json

  # switch llm01 modelProfile, wait for /health to show the new model, then:
  python3 scripts/agent-quality-benchmark.py run \\
      --label qwen38 --model halogen-current --thinking high \\
      --replicas 3 --out /tmp/qbench-qwen38.json

  python3 scripts/agent-quality-benchmark.py compare \\
      /tmp/qbench-qwen4.json /tmp/qbench-qwen38.json

  # validate every task's hidden tests against its starter (must fail) and
  # reference solution (must pass) without calling any model:
  python3 scripts/agent-quality-benchmark.py self-test
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import random
import shutil
import signal
import statistics
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
DEFAULT_TASKS_DIR = SCRIPT_DIR / "quality-tasks"
DEFAULT_HEALTH_URL = "http://192.168.0.29:8731/health"
DEFAULT_GRADE_CMD = ["python3", "-m", "unittest", "discover", "-s", "_hidden_tests", "-t", ".", "-v"]


# ---------------------------------------------------------------------------
# Task handling and grading
# ---------------------------------------------------------------------------


def load_tasks(tasks_dir: Path, only: list[str] | None = None) -> list[Path]:
    if not tasks_dir.is_dir():
        raise SystemExit(f"tasks dir does not exist: {tasks_dir}")
    tasks = sorted(p for p in tasks_dir.iterdir() if p.is_dir() and (p / "tests").is_dir())
    if only:
        wanted = set(only)
        tasks = [t for t in tasks if t.name in wanted]
        missing = wanted - {t.name for t in tasks}
        if missing:
            raise SystemExit(f"unknown tasks: {sorted(missing)}")
    if not tasks:
        raise SystemExit(f"no tasks found in {tasks_dir}")
    return tasks


def load_meta(task_dir: Path) -> dict:
    meta_path = task_dir / "meta.json"
    if not meta_path.exists():
        return {}
    return json.loads(meta_path.read_text())


def copy_tree(src: Path, dst: Path) -> None:
    if not src.is_dir():
        return
    for item in src.iterdir():
        target = dst / item.name
        if item.is_dir():
            if target.exists():
                copy_tree(item, target)
            else:
                shutil.copytree(item, target)
        else:
            shutil.copy2(item, target)


def suite_fingerprint(tasks_dir: Path, tasks: list[Path]) -> str:
    """Stable hash of prompt/starter/reference/tests/meta content of a task set."""
    h = hashlib.sha256()
    for task in sorted(tasks, key=lambda p: p.name):
        for path in sorted(task.rglob("*")):
            if not path.is_file() or "__pycache__" in path.parts:
                continue
            rel = path.relative_to(tasks_dir).as_posix()
            h.update(rel.encode())
            h.update(b"\0")
            h.update(path.read_bytes())
            h.update(b"\0")
    return h.hexdigest()[:16]


def run_grader(task_dir: Path, ws: Path, meta: dict) -> tuple[int, str, bool]:
    """Copy hidden tests into the workspace and run the task's grader."""
    hidden = ws / "_hidden_tests"
    if hidden.exists():
        shutil.rmtree(hidden)
    shutil.copytree(task_dir / "tests", hidden)
    (hidden / "__init__.py").write_text("")
    cmd = meta.get("test_command") or DEFAULT_GRADE_CMD
    if isinstance(cmd, str):
        cmd = ["bash", "-c", cmd]
    timeout = meta.get("grade_timeout_s", 120)
    env = dict(os.environ)
    env["PYTHONPATH"] = str(ws) + os.pathsep + env.get("PYTHONPATH", "")
    try:
        proc = subprocess.run(
            cmd,
            cwd=ws,
            env=env,
            capture_output=True,
            text=True,
            timeout=timeout,
        )
    except subprocess.TimeoutExpired:
        return 124, f"grader timed out after {timeout}s", True
    out = (proc.stdout or "") + (proc.stderr or "")
    return proc.returncode, out[-2000:], False


# ---------------------------------------------------------------------------
# pi invocation and event parsing
# ---------------------------------------------------------------------------


def fetch_health(url: str | None) -> dict | None:
    if not url:
        return None
    try:
        with urllib.request.urlopen(url, timeout=5) as r:
            data = json.loads(r.read())
    except Exception as e:  # provenance only; never fail the run on it
        return {"error": str(e)}
    keep = (
        "status", "model", "version", "slots", "slot_ctx", "kv_pool_positions",
        "in_flight", "queued", "busy", "reasoning_effort_default",
        "reasoning_effort_values", "thinking_control",
    )
    return {k: data.get(k) for k in keep if k in data}


def parse_pi_stream(stdout: str) -> dict:
    """Extract token usage, turns and tool calls from `pi --mode json` output."""
    totals = {"input_tokens": 0, "output_tokens": 0, "reasoning_tokens": 0, "cache_read_tokens": 0}
    assistant_messages = 0
    turns = 0
    tool_calls = 0
    for line in stdout.splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            ev = json.loads(line)
        except json.JSONDecodeError:
            continue
        etype = ev.get("type")
        if etype == "message_end":
            msg = ev.get("message") or {}
            if msg.get("role") == "assistant":
                assistant_messages += 1
                usage = msg.get("usage") or {}
                totals["input_tokens"] += int(usage.get("input") or 0)
                totals["output_tokens"] += int(usage.get("output") or 0)
                totals["reasoning_tokens"] += int(usage.get("reasoning") or 0)
                totals["cache_read_tokens"] += int(usage.get("cacheRead") or 0)
                for part in msg.get("content") or []:
                    if isinstance(part, dict) and part.get("type") in ("toolCall", "tool_call"):
                        tool_calls += 1
        elif etype == "turn_end":
            turns += 1
    totals["turns"] = turns or assistant_messages
    totals["tool_calls"] = tool_calls
    return totals


def run_one_attempt(
    task_dir: Path,
    replica: int,
    label: str,
    args,
    pi_version: str,
) -> dict:
    meta = load_meta(task_dir)
    timeout = meta.get("timeout_s", args.timeout)
    tmp = Path(tempfile.mkdtemp(prefix=f"qbench-{task_dir.name}-"))
    ws = tmp / "ws"
    ws.mkdir()
    try:
        copy_tree(task_dir / "starter", ws)
        prompt = (task_dir / "prompt.md").read_text()
        cmd = [
            args.pi,
            "-p",
            "--mode", "json",
            "--provider", args.provider,
            "--model", args.model,
            "--thinking", args.thinking,
            "--no-session",
            "--no-extensions",
            "--no-skills",
            "--no-context-files",
            "--no-approve",
            "--tools", args.tools,
            "--",
            prompt,
        ]
        env = dict(os.environ)
        env["PI_OFFLINE"] = "1"
        t0 = time.monotonic()
        timed_out = False
        stdout = ""
        stderr = ""
        pi_rc = None
        proc = subprocess.Popen(
            cmd,
            cwd=ws,
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            start_new_session=True,
        )
        try:
            stdout, stderr = proc.communicate(timeout=timeout)
            pi_rc = proc.returncode
        except subprocess.TimeoutExpired:
            timed_out = True
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            stdout, stderr = proc.communicate()
            pi_rc = proc.returncode
        wall = round(time.monotonic() - t0, 2)
        usage = parse_pi_stream(stdout)
        grade_rc, grade_out, grade_timed_out = run_grader(task_dir, ws, meta)
        passed = (not timed_out) and grade_rc == 0
        return {
            "task": task_dir.name,
            "replica": replica,
            "label": label,
            "passed": passed,
            "timed_out": timed_out,
            "pi_exit_code": pi_rc,
            "wall_clock_s": wall,
            **usage,
            "grade_exit_code": grade_rc,
            "grade_timed_out": grade_timed_out,
            "grade_output_tail": grade_out,
        }
    finally:
        if args.keep_workdirs:
            print(f"  kept workdir: {ws}", file=sys.stderr)
        else:
            shutil.rmtree(tmp, ignore_errors=True)


# ---------------------------------------------------------------------------
# Statistics and comparison
# ---------------------------------------------------------------------------


def wilson_interval(k: int, n: int, z: float = 1.959963984540054) -> tuple[float, float]:
    if n == 0:
        return (0.0, 0.0)
    p = k / n
    denom = 1 + z * z / n
    center = (p + z * z / (2 * n)) / denom
    half = z * math.sqrt((p * (1 - p) + z * z / (4 * n)) / n) / denom
    return (max(0.0, center - half), min(1.0, center + half))


def mcnemar_exact(b: int, c: int) -> float:
    """Two-sided exact binomial p-value for discordant pairs (b, c)."""
    n = b + c
    if n == 0:
        return 1.0
    k = min(b, c)
    tail = sum(math.comb(n, i) for i in range(0, k + 1)) / (2 ** n)
    return min(1.0, 2 * tail)


def _comb(n: int, k: int) -> int:
    if k < 0 or k > n:
        return 0
    return math.comb(n, k)


def summarize_arm(results: list[dict]) -> dict:
    n = len(results)
    passed = sum(1 for r in results if r["passed"])
    lo, hi = wilson_interval(passed, n)
    walls = [r["wall_clock_s"] for r in results]
    walls_pass = [r["wall_clock_s"] for r in results if r["passed"]]
    reasoning = [r.get("reasoning_tokens", 0) for r in results]
    reasoning_pass = [r.get("reasoning_tokens", 0) for r in results if r["passed"]]
    turns = [r.get("turns", 0) for r in results]

    by_task: dict[str, list[dict]] = {}
    for r in results:
        by_task.setdefault(r["task"], []).append(r)
    max_runs = max((len(rs) for rs in by_task.values()), default=0)
    envelope = {}
    for k in range(2, max_runs + 1):
        tasks_k = [rs for rs in by_task.values() if len(rs) >= k]
        if not tasks_k:
            continue
        p_at = []
        p_hat = []
        for rs in tasks_k:
            m = len(rs)
            c = sum(1 for r in rs if r["passed"])
            p_at.append(1 - _comb(m - c, k) / _comb(m, k))
            p_hat.append(_comb(c, k) / _comb(m, k))
        envelope[str(k)] = {
            "pass_at_k": sum(p_at) / len(p_at),
            "pass_hat_k": sum(p_hat) / len(p_hat),
        }

    by_replica: dict[int, list[dict]] = {}
    for r in results:
        by_replica.setdefault(r["replica"], []).append(r)
    replica_rates = [
        sum(1 for r in rs if r["passed"]) / len(rs) for _, rs in sorted(by_replica.items())
    ]
    run_sd = statistics.stdev(replica_rates) if len(replica_rates) >= 2 else 0.0

    timeouts = sum(1 for r in results if r.get("timed_out"))
    pi_errors = sum(
        1
        for r in results
        if not r["passed"] and not r.get("timed_out") and r.get("pi_exit_code") not in (0, None)
    )
    test_failures = sum(
        1
        for r in results
        if not r["passed"] and not r.get("timed_out") and r.get("pi_exit_code") in (0, None)
    )

    return {
        "n": n,
        "passed": passed,
        "pass_rate": passed / n if n else 0.0,
        "ci95": [lo, hi],
        "run_sd": run_sd,
        "envelope": envelope,
        "median_wall_all": statistics.median(walls) if walls else 0.0,
        "median_wall_pass": statistics.median(walls_pass) if walls_pass else None,
        "median_reasoning_tokens": statistics.median(reasoning) if reasoning else 0.0,
        "median_reasoning_pass": (
            statistics.median(reasoning_pass) if reasoning_pass else None
        ),
        "median_turns": statistics.median(turns) if turns else 0.0,
        "timed_out": timeouts,
        "pi_errors": pi_errors,
        "test_failures": test_failures,
    }


def bootstrap_median_ci(deltas: list[float], seed: int = 20261222, iters: int = 2000) -> tuple[float, float, float] | None:
    if not deltas:
        return None
    rng = random.Random(seed)
    n = len(deltas)
    meds = []
    for _ in range(iters):
        sample = [deltas[rng.randrange(n)] for _ in range(n)]
        meds.append(statistics.median(sample))
    meds.sort()
    lo = meds[int(0.025 * iters)]
    hi = meds[min(iters - 1, int(0.975 * iters))]
    return (statistics.median(deltas), lo, hi)


def compare_files(path_a: Path, path_b: Path) -> int:
    a = json.loads(path_a.read_text())
    b = json.loads(path_b.read_text())
    ma, mb = a["meta"], b["meta"]
    for field in ("thinking", "pi_version", "tools"):
        if ma.get(field) != mb.get(field):
            print(
                f"WARNING: arms differ in {field}: A={ma.get(field)!r} B={mb.get(field)!r} "
                "(comparison is confounded)",
                file=sys.stderr,
            )
    if ma.get("suite_fingerprint") != mb.get("suite_fingerprint"):
        print(
            f"WARNING: suite fingerprint differs: A={ma.get('suite_fingerprint')!r} "
            f"B={mb.get('suite_fingerprint')!r}",
            file=sys.stderr,
        )
    ra = {(r["task"], r["replica"]): r for r in a["results"]}
    rb = {(r["task"], r["replica"]): r for r in b["results"]}
    keys = sorted(set(ra) & set(rb))
    missing = sorted(set(ra) ^ set(rb))
    if missing:
        print(f"WARNING: {len(missing)} runs present in only one arm were dropped: {missing}", file=sys.stderr)
    if not keys:
        print("no paired runs to compare", file=sys.stderr)
        return 1

    sa = summarize_arm([ra[k] for k in keys])
    sb = summarize_arm([rb[k] for k in keys])
    b_cnt = sum(1 for k in keys if ra[k]["passed"] and not rb[k]["passed"])
    c_cnt = sum(1 for k in keys if not ra[k]["passed"] and rb[k]["passed"])
    p = mcnemar_exact(b_cnt, c_cnt)

    print(f"Arm A: {ma.get('label')}  model={ma.get('model')} thinking={ma.get('thinking')} pi={ma.get('pi_version')}")
    if ma.get("health_start"):
        print(f"       health: {json.dumps(ma['health_start'])}")
    print(f"Arm B: {mb.get('label')}  model={mb.get('model')} thinking={mb.get('thinking')} pi={mb.get('pi_version')}")
    if mb.get("health_start"):
        print(f"       health: {json.dumps(mb['health_start'])}")
    print(f"\nPaired runs: {len(keys)}")
    print(f"{'metric':28s} {'A':>14s} {'B':>14s}")
    for name, key in [
        ("pass@1", "pass_rate"),
        ("95% CI low", None),
        ("95% CI high", None),
        ("n passed / n", None),
        ("median wall all (s)", "median_wall_all"),
        ("median wall pass (s)", "median_wall_pass"),
        ("median reasoning tok", "median_reasoning_tokens"),
        ("median turns", "median_turns"),
        ("timeouts", "timed_out"),
    ]:
        def fmt(s, k, name):
            if name == "pass@1":
                return f"{s['pass_rate']:.3f}"
            if name == "95% CI low":
                return f"{s['ci95'][0]:.3f}"
            if name == "95% CI high":
                return f"{s['ci95'][1]:.3f}"
            if name == "n passed / n":
                return f"{s['passed']}/{s['n']}"
            v = s.get(k)
            return "-" if v is None else (f"{v:.2f}" if isinstance(v, float) else str(v))
        print(f"{name:28s} {fmt(sa, key, name):>14s} {fmt(sb, key, name):>14s}")
    print(f"{'run-to-run SD':28s} {sa['run_sd']:14.3f} {sb['run_sd']:14.3f}")
    for k in sorted(set(sa["envelope"]) & set(sb["envelope"]), key=int):
        ea, eb = sa["envelope"][k], sb["envelope"][k]
        print(f"{f'pass@{k} (optimistic)':28s} {ea['pass_at_k']:14.3f} {eb['pass_at_k']:14.3f}")
        print(f"{f'pass^{k} (all {k} pass)':28s} {ea['pass_hat_k']:14.3f} {eb['pass_hat_k']:14.3f}")
    print(f"{'timeouts/pi_err/test_fail':28s} "
          f"{sa['timed_out']}/{sa['pi_errors']}/{sa['test_failures']:<10d}"
          f"{sb['timed_out']}/{sb['pi_errors']}/{sb['test_failures']:<8d}")
    print(f"\nDiscordant pairs: A-only pass = {b_cnt}, B-only pass = {c_cnt}")
    print(f"Exact McNemar p-value (two-sided): {p:.4f}")

    tasks = sorted({k[0] for k in keys})
    print("\nPer-task pass counts and median wall clock (s) / reasoning tokens:")
    print(f"{'task':22s} {'A pass':>7s} {'B pass':>7s} {'wall A':>8s} {'wall B':>8s} {'reas A':>8s} {'reas B':>8s} {'category':>12s}")
    ceiling_tasks = floor_tasks = informative_tasks = 0
    for task in tasks:
        ka = [k for k in keys if k[0] == task]
        ra_task = [ra[k] for k in ka]
        rb_task = [rb[k] for k in ka]
        wa = statistics.median([r["wall_clock_s"] for r in ra_task])
        wb = statistics.median([r["wall_clock_s"] for r in rb_task])
        ta = statistics.median([r.get("reasoning_tokens", 0) for r in ra_task])
        tb = statistics.median([r.get("reasoning_tokens", 0) for r in rb_task])
        if all(r["passed"] for r in ra_task) and all(r["passed"] for r in rb_task):
            category = "ceiling"
            ceiling_tasks += 1
        elif all(not r["passed"] for r in ra_task) and all(not r["passed"] for r in rb_task):
            category = "floor"
            floor_tasks += 1
        else:
            category = "informative"
            informative_tasks += 1
        print(
            f"{task:22s} "
            f"{sum(1 for r in ra_task if r['passed'])}/{len(ra_task):<5d} "
            f"{sum(1 for r in rb_task if r['passed'])}/{len(rb_task):<5d} "
            f"{wa:8.2f} {wb:8.2f} {ta:8.0f} {tb:8.0f} {category:>12s}"
        )
    print(
        f"Task discrimination: ceiling={ceiling_tasks} floor={floor_tasks} "
        f"informative={informative_tasks} (of {len(tasks)} tasks)"
    )

    both_pass = [k for k in keys if ra[k]["passed"] and rb[k]["passed"]]
    if both_pass:
        wall_deltas = [rb[k]["wall_clock_s"] - ra[k]["wall_clock_s"] for k in both_pass]
        reas_deltas = [
            rb[k].get("reasoning_tokens", 0) - ra[k].get("reasoning_tokens", 0)
            for k in both_pass
        ]
        wall_ci = bootstrap_median_ci(wall_deltas)
        reas_ci = bootstrap_median_ci(reas_deltas)
        print(f"\nPaired cost on both-pass runs (n={len(both_pass)}, delta = B - A):")
        if wall_ci:
            print(f"  median wall-clock delta: {wall_ci[0]:+.2f}s  bootstrap 95% CI [{wall_ci[1]:+.2f}, {wall_ci[2]:+.2f}]")
        if reas_ci:
            print(f"  median reasoning-token delta: {reas_ci[0]:+.0f}  bootstrap 95% CI [{reas_ci[1]:+.0f}, {reas_ci[2]:+.0f}]")

    if len(keys) < 30:
        print(f"NOTE: {len(keys)} paired runs is underpowered; a real 10pp difference usually needs 30+ pairs.")
    if b_cnt == 0 and c_cnt == 0:
        print(
            "NOTE: no discordant pass/fail pairs -- both arms agree on every paired run "
            "(ceiling/floor tasks only); pass@1 cannot rank them. Add harder tasks or compare "
            "the cost metrics above."
        )
    if p >= 0.05:
        print("Verdict: pass@1 difference is not statistically significant at this sample size.")
    else:
        better = "A" if b_cnt > c_cnt else "B"
        print(f"Verdict: pass@1 difference is significant; {better} passes more paired tasks.")
    return 0


# ---------------------------------------------------------------------------
# Self-test
# ---------------------------------------------------------------------------


def self_test(tasks_dir: Path, verbose: bool) -> int:
    tasks = load_tasks(tasks_dir)
    failures = []
    qdir = Path(tempfile.mkdtemp(prefix="qbench-selftest-"))
    try:
        for task in tasks:
            meta = load_meta(task)
            results = {}
            for kind in ("starter", "reference"):
                ws = qdir / f"{task.name}-{kind}"
                ws.mkdir()
                copy_tree(task / "starter", ws)
                if kind == "reference":
                    copy_tree(task / "reference", ws)
                rc, out, timed_out = run_grader(task, ws, meta)
                results[kind] = (rc == 0, rc, timed_out, out)
            ok_fail = not results["starter"][0]
            ok_pass = results["reference"][0]
            ok = ok_fail and ok_pass
            status = "OK" if ok else "FAIL"
            print(f"[{status}] {task.name}: starter_fails={ok_fail} reference_passes={ok_pass}")
            if not ok or verbose:
                for kind in ("starter", "reference"):
                    passed, rc, to, out = results[kind]
                    print(f"    {kind}: passed={passed} rc={rc} timeout={to}")
                    if not ok and out:
                        print("    " + out[-800:].replace("\n", "\n    "))
            if not ok:
                failures.append(task.name)
    finally:
        shutil.rmtree(qdir, ignore_errors=True)
    if failures:
        print(f"self-test failures: {failures}", file=sys.stderr)
        return 1
    print(f"all {len(tasks)} tasks self-test OK")
    return 0


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------


def cmd_run(args) -> int:
    tasks_dir = Path(args.tasks_dir).resolve()
    tasks = load_tasks(tasks_dir, args.tasks.split(",") if args.tasks else None)
    fingerprint = suite_fingerprint(tasks_dir, tasks)
    if args.shuffle_seed is not None:
        random.Random(args.shuffle_seed).shuffle(tasks)
    pi_version = subprocess.run([args.pi, "--version"], capture_output=True, text=True).stdout.strip()
    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)

    data = None
    completed = set()
    if args.resume and out_path.exists():
        data = json.loads(out_path.read_text())
        completed = {(r["task"], r["replica"]) for r in data.get("results", [])}
        print(f"resuming {out_path}: {len(completed)} runs already done")

    meta = {
        "schema": 1,
        "label": args.label,
        "provider": args.provider,
        "model": args.model,
        "thinking": args.thinking,
        "pi_bin": args.pi,
        "pi_version": pi_version,
        "tools": args.tools,
        "replicas": args.replicas,
        "tasks_dir": str(tasks_dir),
        "tasks": [t.name for t in tasks],
        "suite_fingerprint": fingerprint,
        "shuffle_seed": args.shuffle_seed,
        "started_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "health_start": fetch_health(args.health_url),
    }
    if data is not None:
        if data["meta"].get("suite_fingerprint") != fingerprint:
            raise SystemExit(
                "cannot resume: task suite fingerprint changed since this file was written "
                f"(file={data['meta'].get('suite_fingerprint')!r}, now={fingerprint!r})"
            )
    if data is None:
        data = {"meta": meta, "results": []}
    else:
        data["meta"].setdefault("resumed_at", []).append(meta["started_at"])

    print(
        f"arm={args.label} model={args.model} provider={args.provider} "
        f"thinking={args.thinking} replicas={args.replicas} tasks={len(tasks)}"
    )
    print(f"pi={pi_version} health={json.dumps(meta['health_start'])}")
    for task in tasks:
        for replica in range(1, args.replicas + 1):
            key = (task.name, replica)
            if key in completed:
                continue
            r = run_one_attempt(task, replica, args.label, args, pi_version)
            data["results"].append(r)
            out_path.write_text(json.dumps(data, indent=2) + "\n")
            print(
                f"  {task.name} r{replica}: passed={r['passed']} "
                f"wall={r['wall_clock_s']}s turns={r['turns']} "
                f"reasoning={r['reasoning_tokens']} tok"
                + (" TIMEOUT" if r["timed_out"] else "")
            )
    data["meta"]["finished_at"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    data["meta"]["health_end"] = fetch_health(args.health_url)
    out_path.write_text(json.dumps(data, indent=2) + "\n")
    s = summarize_arm(data["results"])
    print(
        f"\n{args.label}: pass@1={s['pass_rate']:.3f} "
        f"({s['passed']}/{s['n']}, 95% CI {s['ci95'][0]:.3f}-{s['ci95'][1]:.3f}) "
        f"median_wall={s['median_wall_all']}s median_reasoning={s['median_reasoning_tokens']} tok"
    )
    print(f"results: {out_path}")
    return 0


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)

    run = sub.add_parser("run", help="run the task suite against one endpoint/model arm")
    run.add_argument("--label", required=True, help="short arm label recorded in results")
    run.add_argument("--out", required=True, help="JSON results file")
    run.add_argument("--provider", default="llm01-halogen")
    run.add_argument("--model", default="halogen-current")
    run.add_argument("--thinking", default="high", choices=["off", "minimal", "low", "medium", "high", "xhigh", "max"])
    run.add_argument("--pi", default="pi", help="pi executable")
    run.add_argument("--tools", default="read,write,edit,bash")
    run.add_argument("--tasks-dir", default=str(DEFAULT_TASKS_DIR))
    run.add_argument("--tasks", default="", help="comma-separated task ids (default: all)")
    run.add_argument("--replicas", type=int, default=3)
    run.add_argument("--timeout", type=int, default=600, help="per-task pi timeout in seconds (meta.json timeout_s overrides)")
    run.add_argument("--health-url", default=DEFAULT_HEALTH_URL, help="halogen /health URL recorded as provenance; empty disables")
    run.add_argument("--keep-workdirs", action="store_true")
    run.add_argument("--resume", action="store_true", help="skip (task, replica) pairs already present in --out")
    run.add_argument("--shuffle-seed", type=int, default=None, help="randomize task order with this seed")
    run.set_defaults(func=cmd_run)

    cmp_ = sub.add_parser("compare", help="paired comparison of two run result files")
    cmp_.add_argument("file_a")
    cmp_.add_argument("file_b")

    st = sub.add_parser("self-test", help="verify starter fails and reference passes every task")
    st.add_argument("--tasks-dir", default=str(DEFAULT_TASKS_DIR))
    st.add_argument("--verbose", action="store_true")

    args = p.parse_args()
    if args.cmd == "run":
        return cmd_run(args)
    if args.cmd == "compare":
        return compare_files(Path(args.file_a), Path(args.file_b))
    if args.cmd == "self-test":
        return self_test(Path(args.tasks_dir), args.verbose)
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
