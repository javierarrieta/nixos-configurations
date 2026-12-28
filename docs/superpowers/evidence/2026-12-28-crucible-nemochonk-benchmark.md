# Crucible v0.62.0 (Nemochonk) on llm01 — Agent Benchmark vs 2026-12-24 Baseline (2026-12-28)

## Setup

| Item | Value |
|------|-------|
| Backend | `crucible` **`0.62.0`** (was 0.55.0; image pin bump in PR #259, merged as `bb76cba`) |
| Model | `nemochonk` (`mistralai/NemoChonk-Nano-95B-A7B-Preview`), stable ID `halogen-current` |
| API | OpenAI-compatible, `http://192.168.0.29:8731/v1` (nginx → crucible loopback 8790) |
| Hardware | AMD Strix Halo APU iGPU (126 GiB GTT) |
| Runtime settings | `context: 393216` (was 262144), `sessions: 8` (was 4), thinking enabled |
| Benchmark | `scripts/agent-benchmark.py`, identical args to the 2026-12-24 run |
| Harness caveat | first attempt used `--base-url .../v1`; the harness appends `/v1` itself, so the URL double-segments and every turn 502s ("This endpoint is not supported"). Use the bare origin. |

Both runs completed with **zero errored turns** (hit 5×5, miss 3×3).

## Hit mode (5 rounds × 5 turns) — `2026-12-28-agent-benchmark-crucible-nemochonk-hit.json`

| Metric | base 0.55.0 | new 0.62.0 | Δ |
|--------|------------:|-----------:|--:|
| TTFT p50 (ms) | 622.8 | 581.5 | −6.6% |
| TTFT mean (ms) | 756.2 | 499.0 | −34.0% |
| TTFT p95 (ms) | 2,399.1 | 657.7 | **−72.6%** |
| Total p50 (ms) | 2,158 | 1,345 | −37.7% |
| Total p95 (ms) | 4,944 | 1,851 | −62.6% |
| Eff tps p50 | 58.8 | 63.9 | +8.7% |
| Eff tps mean | 61.3 | 70.7 | +15.3% |
| Eff tps p95 | 91.7 | 107.1 | +16.8% |
| Cold round-1 turn-1 TTFT (ms) | 4,545 | 2,285 | **−49.7%** |
| Warm round-open TTFT (ms) | 44–47 | 67–70 | +~23 ms |

Context matched (mean 7,728 vs 7,746; max 9,531 vs 9,541).

**Pattern change**: 0.55.0 settled turns 2–5 at ~540–660 ms TTFT; 0.62.0 holds
~570–660 ms but the round-opening cached prefix now hits 67–70 ms *and* the
tail is far tighter (p95 658 ms vs 2.4 s). The mid-turn ~0.6 s TTFTs in round
1 persist into later rounds only for growing-context turns; repeated-prefix
turns in rounds 3–5 reach 67 ms.

## Miss mode (3 rounds × 3 turns) — `2026-12-28-agent-benchmark-crucible-nemochonk-miss.json`

| Metric | base 0.55.0 | new 0.62.0 | Δ |
|--------|------------:|-----------:|--:|
| TTFT p50 (ms) | 3,058.4 | 2,564.2 | −16.2% |
| TTFT p95 (ms) | 3,419.7 | 2,857.7 | −16.4% |
| Total p50 (ms) | 4,611 | 3,078 | −33.2% |
| Eff tps p50 | 27.5 | 21.0 | **−23.6%** |
| Eff tps mean | 27.9 | 23.2 | −16.7% |

Context matched (mean 6,841 vs 6,858; max 7,732 vs 7,764).

Cold prefill got faster (TTFT −16%), but end-to-end throughput per turn
dropped — more of each turn's wall time is decode, less is prefill, and the
shorter outputs (64 tok typical) amortize the faster prefill less than the
baseline's longer turns did.

## Verdict

- **Hit mode (the realistic agent path): strictly better.** p95 TTFT −73%,
  total turn −38%, effective throughput +9–17%, and cold prefill halved.
- **Miss mode: faster to first token, slower overall.** TTFT −16%, but
  eff-tps −24%. Worth a re-measure with more output tokens before treating
  the decode regression as real; single 3×3 run, ±20% noise plausible.
- Runtime config differs from baseline (context 262144→393216, sessions
  4→8). Neither run came close to either limit, so contention is an
  unlikely explanation, but the comparison is not perfectly controlled.

## Deployment incident during this benchmark (context for the numbers)

The v0.62.0 image rollout hit a **restart storm**: `crucible-pull.service`
waits only 300 s (`handoffWait`) for the engine to return to `active` after
its `try-restart`, but v0.62.0 takes ~345 s to load weights. Every run timed
out 43 s after a *healthy* engine became ready, exited 1, and
`Restart=on-failure` re-ran it — killing the engine every ~6 min, 17 times
(07:52–09:40 UTC). The module's `StartLimitBurst=10 / 3600s` never fired (no
"start request repeated too quickly" in the logs), so the storm had no
self-limit. Resolved by `sudo systemctl stop crucible-pull` on llm01
(09:45:56); benchmark ran against the stable engine from 09:46 onward.
Upstream issue candidate for `crucible-strix-halo-flake`: raise `handoffWait`
above real activation time and/or fix the rate limit. The `pending` marker
means the next deploy will retry the hand-off and hit the same race.

## Files

- `2026-12-28-agent-benchmark-crucible-nemochonk-hit.json`
- `2026-12-28-agent-benchmark-crucible-nemochonk-miss.json`
- Baseline: `2026-12-24-crucible-nemochonk-benchmark.md`