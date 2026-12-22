# Halogen Qwen4 vs Qwen3.8 — Agent Quality Benchmark (2026-12-22)

## Setup

| Item | Value |
|------|-------|
| Backend | `halogen-flash-server` 0.23.6 (api/engine match) |
| Suite | `scripts/quality-tasks/` — 22 tasks, fingerprint `40d3021b4183c733` |
| Harness | `scripts/agent-quality-benchmark.py`, driving `pi 1.10.0` (`-p --mode json`, no extensions/skills/context files/sessions) |
| Arms | `qwen4` = profile `qwen4-35b-a3b-ht4`; `qwen38` = profile `qwen38-flash-next`; both served as `halogen-current` |
| Controls | `--thinking high` explicitly on both arms; `--replicas 3`; `--shuffle-seed 20261222`; serial execution; per-task timeout 600 s (`shortest-path` 900 s) |
| Runs | 22 tasks × 3 replicas = 66 paired runs per arm |
| Endpoint at start | Qwen4: `slots: 8`, `kv_pool_positions: 524288`, `reasoning_effort_default: "high"`; Qwen3.8: `slots: 4`, `kv_pool_positions: 786432`, `reasoning_effort_default: "xhigh"` (the arm flag pins `high`) |
| Results | `2026-12-22-agent-quality-qwen4.json`, `2026-12-22-agent-quality-qwen38.json` (`grade_output_tail` kept only for failures, truncated) |

## Results (66 paired runs)

| Metric | Qwen4 | Qwen3.8 |
|--------|-------|---------|
| pass@1 | 0.894 (59/66) | 0.939 (62/66) |
| 95% CI (Wilson) | 0.797–0.948 | 0.854–0.976 |
| Run-to-run SD | 0.052 | 0.026 |
| pass@2 (optimistic) | 0.970 | 1.000 |
| pass^2 (all 2 pass) | 0.818 | 0.879 |
| pass@3 (optimistic) | 1.000 | 1.000 |
| pass^3 (all 3 pass) | 0.773 | 0.818 |
| Test failures | 6 | 1 |
| Timeouts (counted as fail) | 1 | 3 |
| pi errors | 0 | 0 |
| Median wall clock, all runs | 67.0 s | 126.7 s |
| Median wall clock, passing | 65.0 s | 118.5 s |
| Median reasoning tokens | 848 | 2,438 |
| Median turns | 6.5 | 8.5 |

**Paired correctness:** discordant pairs — Qwen4-only pass = 1, Qwen3.8-only pass = 4;
exact two-sided McNemar **p = 0.375**. The +4.5 pp pass@1 difference is not
statistically significant at this sample size.

**Paired cost on the 58 runs both pass (delta = Qwen3.8 − Qwen4):**

- median wall-clock delta: **+33.0 s** (bootstrap 95% CI +21.9 to +41.5)
- median reasoning-token delta: **+343** (bootstrap 95% CI +140 to +613)

## Per-task results

| Task | Qwen4 pass | Qwen3.8 pass | Qwen4 wall (s) | Qwen3.8 wall (s) | Category |
|------|-----------:|-------------:|---------------:|-----------------:|----------|
| bugfix-config-merge | 3/3 | 3/3 | 37.00 | 53.14 | ceiling |
| bugfix-stats | 3/3 | 3/3 | 10.11 | 16.97 | ceiling |
| cron-expr | 3/3 | 3/3 | 222.37 | 135.82 | ceiling |
| csv2jsonl-cli | 3/3 | 3/3 | 11.94 | 52.03 | ceiling |
| expr-eval | 3/3 | 3/3 | 68.92 | 97.62 | ceiling |
| ini-parser | 3/3 | 3/3 | 36.02 | 62.90 | ceiling |
| interval-merge | 3/3 | 3/3 | 10.13 | 18.55 | ceiling |
| interval-set | 3/3 | 3/3 | 167.97 | 179.25 | ceiling |
| json-patch | 3/3 | 3/3 | 119.48 | 352.44 | ceiling |
| json-schema-lite | 2/3 | 2/3 | 110.32 | 348.97 | informative |
| jsonpath-lite | 3/3 | 3/3 | 103.20 | 131.56 | ceiling |
| ledger-bugfix | 3/3 | 3/3 | 108.17 | 211.06 | ceiling |
| lru-cache | 3/3 | 3/3 | 9.29 | 50.82 | ceiling |
| parse-duration | 3/3 | 3/3 | 14.57 | 78.16 | ceiling |
| rate-limiter | 3/3 | 3/3 | 84.52 | 21.40 | ceiling |
| regex-lite | 2/3 | 2/3 | 247.49 | 348.74 | informative |
| repo-shop | 1/3 | 2/3 | 92.88 | 216.69 | informative |
| semver-compare | 3/3 | 3/3 | 74.62 | 121.63 | ceiling |
| shell-expand | 1/3 | 2/3 | 30.38 | 596.14 | informative |
| shortest-path | 3/3 | 3/3 | 241.12 | 176.28 | ceiling |
| ttl-lru-cache | 3/3 | 3/3 | 36.29 | 63.57 | ceiling |
| unified-diff | 2/3 | 3/3 | 164.97 | 224.69 | informative |

Task discrimination: **ceiling = 17, floor = 0, informative = 5** of 22 tasks.
The suite still has a high ceiling; 17 tasks both arms solved on all replicas.

## Failure detail

Qwen4 (7 failures):
- `shell-expand` r1, r2 — test failures (escape/quote parsing)
- `json-schema-lite` r2 — test failure (empty `type` list validation)
- `unified-diff` r2 — test failure (delete-all hunk)
- `repo-shop` r1, r3 — test failures (SKU merge/price update)
- `regex-lite` r1 — timeout at 600 s (37 turns, 17,959 reasoning tokens)

Qwen3.8 (4 failures):
- `shell-expand` r2 — timeout at 600 s
- `json-schema-lite` r3 — timeout at 600 s
- `regex-lite` r1 — timeout at 600 s
- `repo-shop` r3 — test failure after 410.9 s / 9,996 reasoning tokens

## Caveats

- Single-run calibration was misleading: a 1-replica Qwen4 calibration scored
  19/22 (0.864) with different failing tasks; the 3-replica arm scored 0.894
  with 5 pp run-to-run SD. Multi-run evaluation is required (see
  `scripts/quality-tasks/README.md`).
- Timeouts are counted as failures; Qwen3.8's lower test-failure count is
  partly offset by 3 timeouts from being ~2× slower.
- The suite is preserved as-is (fingerprint `40d3021b4183c733`) across both arms;
  previous 16/20-task runs (`qwen4.json`, `qwen4-hard.json`, `qwen4-v3.json`)
  are not comparable to this 22-task run.
- Minimum detectable effect at n=66 is larger than 4.5 pp; a decision between
  these two models on correctness alone needs more tasks/replicas or harder
  (non-ceiling) tasks.
