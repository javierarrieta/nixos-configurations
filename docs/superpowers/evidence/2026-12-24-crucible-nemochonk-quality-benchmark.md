# Crucible Nemochonk vs Halogen Qwen4/Qwen3.8 — Agent Quality Benchmark (2026-12-24)

## Setup

| Item | Value |
|------|-------|
| Backend | `crucible` `0.55.0` (nginx on `0.0.0.0:8731` → crucible loopback `127.0.0.1:8790`) |
| Model | `nemochonk` (`mistralai/NemoChonk-Nano-95B-A7B-Preview`, served as `halogen-current`) |
| Suite | `scripts/quality-tasks/` — 22 tasks, fingerprint `40d3021b4183c733` |
| Harness | `scripts/agent-quality-benchmark.py`, driving `pi 1.10.0` (`-p --mode json`, no extensions/skills/context files/sessions) |
| Arms | `nemochonk` (this run); `qwen4` / `qwen38` baselines from 2026-12-22 on the same suite fingerprint |
| Controls | `--thinking high` on all arms; `--replicas 3`; `--shuffle-seed 20261224` for nemochonk (baselines: `20261222`); serial execution; per-task timeout 600 s (`shortest-path` 900 s) |
| Runs | 22 tasks × 3 replicas = 66 paired runs per arm |
| Endpoint | `/health` reported `status: ok`, `queued: 0`, `sessions: 4`, `context: 262144`; `/v1/models` reported `crucible_version: 0.55.0` and capabilities `vision`, `prime`, `think_moe_top_k`, `phase_sampling` |
| Results | `2026-12-24-agent-quality-nemochonk.json`; baselines in `2026-12-22-agent-quality-qwen4.json` / `2026-12-22-agent-quality-qwen38.json` |

## Results (66 paired runs per arm)

| Metric | Qwen4 | Qwen3.8 | Nemochonk |
|--------|------:|--------:|----------:|
| pass@1 | 0.894 (59/66) | 0.939 (62/66) | **0.985 (65/66)** |
| 95% CI (Wilson) | 0.797–0.948 | 0.854–0.976 | 0.919–0.997 |
| Run-to-run SD | 0.052 | 0.026 | 0.026 |
| pass@2 (optimistic) | 0.970 | 1.000 | 1.000 |
| pass^2 (all 2 pass) | 0.818 | 0.879 | **0.970** |
| pass@3 (optimistic) | 1.000 | 1.000 | 1.000 |
| pass^3 (all 3 pass) | 0.773 | 0.818 | **0.955** |
| Test failures | 6 | 1 | 1 |
| Timeouts (counted as fail) | 1 | 3 | 0 |
| pi errors | 0 | 0 | 0 |
| Median wall clock, all runs | 67.0 s | 126.7 s | **64.5 s** |
| Median wall clock, passing | 65.0 s | 118.5 s | **64.8 s** |
| Median reasoning tokens | 848 | 2,438 | 3,034 |
| Median turns | 6.5 | 8.5 | 5.0 |

**Paired correctness vs Qwen4:** discordant pairs — Qwen4-only pass = 1,
Nemochonk-only pass = 7; exact two-sided McNemar **p = 0.0703**. The +9.1 pp
pass@1 difference is not statistically significant at n=66.

**Paired correctness vs Qwen3.8:** discordant pairs — Qwen3.8-only pass = 1,
Nemochonk-only pass = 4; exact two-sided McNemar **p = 0.375**. Not significant.

**Paired cost on both-pass runs (delta = Nemochonk − baseline):**

- vs Qwen4 (n=58): median wall-clock **+0.79 s** (bootstrap 95% CI −11.48 to
  +8.58), median reasoning tokens **+1,259** (CI +560 to +2,103).
- vs Qwen3.8 (n=61): median wall-clock **−41.56 s** (CI −62.70 to −23.13),
  median reasoning tokens **+598** (CI +246 to +1,366).

Nemochonk uses more reasoning tokens than both baselines (~3.6× Qwen4,
~1.25× Qwen3.8) while matching Qwen4's median wall clock and beating Qwen3.8's
wall clock, largely because it avoids the baseline timeout failures (0 vs 1
and 3) and finishes in fewer turns.

## Per-task results

Median wall clock is across the 3 replicas; pass is passed/replicas.

| Task | Qwen4 | Qwen3.8 | Nemochonk | Qwen4 wall (s) | Qwen3.8 wall (s) | Nemochonk wall (s) |
|------|------:|--------:|----------:|---------------:|-----------------:|-------------------:|
| bugfix-config-merge | 3/3 | 3/3 | 3/3 | 37.00 | 53.14 | 29.09 |
| bugfix-stats | 3/3 | 3/3 | 3/3 | 10.11 | 16.97 | 180.86 |
| cron-expr | 3/3 | 3/3 | 3/3 | 222.37 | 135.82 | 63.76 |
| csv2jsonl-cli | 3/3 | 3/3 | 3/3 | 11.94 | 52.03 | 21.69 |
| expr-eval | 3/3 | 3/3 | 3/3 | 68.92 | 97.62 | 64.21 |
| ini-parser | 3/3 | 3/3 | 3/3 | 36.02 | 62.90 | 49.36 |
| interval-merge | 3/3 | 3/3 | 3/3 | 10.13 | 18.55 | 10.53 |
| interval-set | 3/3 | 3/3 | 3/3 | 167.97 | 179.25 | 70.76 |
| json-patch | 3/3 | 3/3 | 3/3 | 119.48 | 352.44 | 106.67 |
| json-schema-lite | 2/3 | 2/3 | 3/3 | 110.32 | 348.97 | 536.03 |
| jsonpath-lite | 3/3 | 3/3 | 3/3 | 103.20 | 131.56 | 109.41 |
| ledger-bugfix | 3/3 | 3/3 | 3/3 | 108.17 | 211.06 | 82.38 |
| lru-cache | 3/3 | 3/3 | 3/3 | 9.29 | 50.82 | 10.03 |
| parse-duration | 3/3 | 3/3 | 2/3 | 14.57 | 78.16 | 13.28 |
| rate-limiter | 3/3 | 3/3 | 3/3 | 84.52 | 21.40 | 13.94 |
| regex-lite | 2/3 | 2/3 | 3/3 | 247.49 | 348.74 | 142.54 |
| repo-shop | 1/3 | 2/3 | 3/3 | 92.88 | 216.69 | 143.39 |
| semver-compare | 3/3 | 3/3 | 3/3 | 74.62 | 121.63 | 33.36 |
| shell-expand | 1/3 | 2/3 | 3/3 | 30.38 | 596.14 | 76.82 |
| shortest-path | 3/3 | 3/3 | 3/3 | 241.12 | 176.28 | 259.04 |
| ttl-lru-cache | 3/3 | 3/3 | 3/3 | 36.29 | 63.57 | 64.80 |
| unified-diff | 2/3 | 3/3 | 3/3 | 164.97 | 224.69 | 102.64 |

Task discrimination vs Qwen4: **ceiling = 16, floor = 0, informative = 6** of
22 tasks. The suite still has a high ceiling; most tasks are solved by all arms
on all replicas.

## Failure detail

Nemochonk: 1 failure of 66 (no timeouts, no pi errors):

- `parse-duration` r3 (12.72 s, 3 turns, 664 reasoning tokens): test failure;
  `solution.py` was left at the starter's `raise NotImplementedError`, so the
  hidden unittest suite reported 17 errors.

## Caveats

- Baselines are from 2026-12-22 on the same 22-task suite fingerprint
  `40d3021b4183c733`, same `--thinking high`, same pi 1.10.0 and 3 replicas.
- Task order differed (`--shuffle-seed 20261222` for baselines vs `20261224`
  for nemochonk); runs were serial and paired by (task, replica).
- Pass@1 differences against both baselines are not statistically significant
  at n=66; treat the pass@1 ordering as suggestive rather than decisive.
- Nemochonk produces substantially more reasoning tokens; wall-clock results
  include the benefit of fewer timeouts and fewer turns, not just faster steps.
- The harness records only fields shared across backends in `health_start` /
  `health_end`; crucible's `/health` exposes `status`/`queued` in that schema.
  Full validation was recorded separately above.

## Files

- `2026-12-24-agent-quality-nemochonk.json`
- Baselines: `2026-12-22-agent-quality-qwen4.json`, `2026-12-22-agent-quality-qwen38.json`
