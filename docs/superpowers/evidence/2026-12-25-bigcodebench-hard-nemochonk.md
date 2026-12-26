# BigCodeBench-Hard (Instruct) — Nemochonk on llm01 (2026-12-25)

## Setup

| Item | Value |
|------|-------|
| Backend | `crucible` `0.55.0` (llm01 `:8731` → crucible loopback, 8 sessions, context 393216) |
| Model | `nemochonk` (`mistralai/NemoChonk-Nano-95B-A7B-Preview`, served as `halogen-current`) |
| Suite | BigCodeBench-Hard, split `v0.1.4` (`bigcode/bigcodebench-hard`, revision `298d2cc7b96612e15e47313c3603ee124cee0c1f`) |
| Prompt variant | `instruct` (canonical prompts; starter is empty `solution.py`) |
| Suite size | 146 tasks (2 external-network tasks excluded; see Caveats) |
| Suite fingerprint | `96db4468f9e82b2e` |
| Harness | `scripts/agent-quality-benchmark.py`, `pi 1.10.0` (`-p --mode json`, no extensions/skills/context files/sessions) |
| Controls | `--thinking high`, `--replicas 3`, `--shuffle-seed 20261225`, 600 s per-task timeout, serial execution |
| Endpoint health | start/end `status: ok`, `queued: 0` (mid-run spot checks saw active 4–8 / queued up to 6) |
| Runs | 146 tasks × 3 replicas = **438 runs** |
| Run window | replica 1: 09:21–11:06 UTC; replicas 2–3 resumed 15:23–22:44 UTC (2026-12-25) |
| Results JSON | `/home/coder/qbench/bcb-hard-nemochonk-instruct.json` (`.r1-backup.json` keeps replica-1 calibration copy) |

Replica 1 was first run as a 1-replica calibration; replicas 2–3 were
collected via `--resume` with the same suite, model, thinking level, and
shuffle seed. The harness leaves `meta.replicas = 1` in the resumed file
(`resumed_at` records the resume); the file contains 438 results across
replicas 1–3.

## Results (438 runs, 146 tasks × 3 replicas)

| Metric | Value |
|------|------:|
| pass@1 | **0.358** (157 / 438) |
| 95% CI (Wilson) | 0.315–0.404 |
| Run-to-run SD | 0.032 |
| pass@2 (optimistic) | 0.427 |
| pass^2 (all 2 pass) | 0.290 |
| pass@3 (optimistic) | 0.459 |
| pass^3 (all 3 pass) | 0.253 |
| Replica 1 | 56/146 = 0.384 |
| Replica 2 | 54/146 = 0.370 |
| Replica 3 | 47/146 = 0.322 |
| Test failures | 278 |
| Timeouts (counted as fail) | 3 |
| pi errors | 0 |
| Median wall clock, all runs | 43.37 s |
| Median wall clock, passing runs | 47.32 s |
| Median reasoning tokens | 1,637 |
| Median turns | 4.0 |

## Task discrimination

Per-task pass counts across the 3 replicas:

| Passed / 3 | Tasks | Category |
|---:|---:|---|
| 3/3 | 37 | ceiling |
| 2/3 | 16 | informative |
| 1/3 | 14 | informative |
| 0/3 | 79 | floor |

**Ceiling 37, floor 79, informative 30 of 146 tasks.** Most tasks are currently
floor for this model; the 30 mixed-outcome tasks carry the per-replica
variance.

## Timeouts

Three runs hit the 600 s per-task pi timeout (all counted as failures):

- `bcb-445` replica 2 (600.03 s)
- `bcb-445` replica 3 (600.02 s) — replica 1 passed
- `bcb-760` replica 3 (600.08 s) — replicas 1 and 2 passed

All other 278 failures were grader/test failures, not harness or pi errors.

## Caveats

- **Single arm only.** There is no paired baseline (Qwen4/Qwen3.8 not run on
  BigCodeBench-Hard), so this establishes the first score, not a ranking.
- **Two of 148 tasks excluded for local network behavior:** `bcb-101` fetches
  `http://lib.stat.cmu.edu/datasets/boston` (unreachable connect timeout from
  this workspace) and `bcb-590` fetches Wikimedia with urllib's default
  User-Agent (HTTP 403 from this host). The canonical reference solutions fail
  their own tests for those tasks here; the 146-task subset passes `self-test`
  146/146.
- **Shared-endpoint timing noise:** the endpoint reported active sessions and
  up to 6 queued requests during mid-run spot checks, so wall-clock and timeout
  figures reflect shared load, not a dedicated benchmark host. Correctness is
  mechanically graded and unaffected by timing except at the 600 s timeout.
- **Not comparable to the 22-task custom suite:** that suite gave nemochonk
  pass@1 0.985 (65/66); BigCodeBench-Hard is a substantially harder,
  library-heavy standardized suite and this is not a regression.
- **Prompt variant:** this run used `instruct`; `complete` is available via
  `scripts/import-bigcodebench-hard.py --variant complete` and is a separate,
  generally easier track.

## Files

- `/home/coder/qbench/bcb-hard-nemochonk-instruct.json`
- `/home/coder/qbench/bcb-hard-nemochonk-instruct.log`
- `/home/coder/qbench/bcb-hard-nemochonk-instruct-r3.log`
- `/home/coder/qbench/bcb-hard-nemochonk-instruct.r1-backup.json`
- Suite provenance: `/home/coder/.cache/qbench/quality-tasks-bcb-hard/provenance.json`
