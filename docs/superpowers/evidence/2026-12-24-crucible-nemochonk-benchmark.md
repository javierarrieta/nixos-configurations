# Crucible (Nemochonk / Mistral 5 Nano) on llm01 — Agent Benchmark Results (2026-12-24)

## Setup

| Item | Value |
|------|-------|
| Backend | `crucible` `0.55.0` (Strix Halo inference engine; nginx on `0.0.0.0:8731` → crucible loopback `127.0.0.1:8790`) |
| Model | `nemochonk` (`mistralai/NemoChonk-Nano-95B-A7B-Preview`, served under the stable ID `halogen-current`) |
| API | OpenAI-compatible, `http://192.168.0.29:8731/v1` |
| Hardware | AMD Strix Halo APU iGPU (126 GiB GTT) |
| Runtime settings | `context: 262144`, `sessions: 4`, `sampling_defaults.enable_thinking: true`; `/v1/models` reports capabilities `vision`, `prime`, `think_moe_top_k`, `phase_sampling` |
| Benchmark | `scripts/agent-benchmark.py` (same harness as the 2026-12-20 Qwen4 run) |

Live `/health` at run time reported `status: ok`, `active: 0`, `queued: 0`,
`sessions: 4`, `context: 262144`, and sampling defaults (thinking enabled,
temperature 1.0, top_p 1.0). `/v1/models` reported `crucible_version: 0.55.0`
with `halogen-current` (and the `halogen-current-prime` mode suffix).

## Agent Benchmark — Prefix Cache HIT (5 rounds × 5 turns)

**File**: `2026-12-24-agent-benchmark-crucible-nemochonk-hit.json`

| Metric | p50 | mean | p95 |
|--------|-----:|-----:|----:|
| TTFT (ms) | 622.8 | 756.2 | 2,399.1 |
| Total turn (ms) | 2,158 | 2,328 | 4,944 |
| Effective tps (TTFT-inclusive) | 58.8 | 61.3 | 91.7 |
| Token latency (ms) | 0.06 | — | 29.9 |

Context: mean 7,746 / max 9,541 tokens.

**Observed pattern**:
- Round 1 turn 1: cold prefill 4,545 ms (fresh ~5.9k ctx)
- Rounds 2–5 turn 1: **TTFT 44–47 ms** (prefix cache retained across sessions)
- Turns 2–5 after the first round: TTFT ~538–660 ms (prefix cache hit)

## Agent Benchmark — Cache MISS (3 rounds × 3 turns)

**File**: `2026-12-24-agent-benchmark-crucible-nemochonk-miss.json`

| Metric | p50 | mean | p95 |
|--------|-----:|-----:|----:|
| TTFT (ms) | 3,058.4 | 3,044.6 | 3,419.7 |
| Total turn (ms) | 4,611 | 4,589 | 5,175 |
| Effective tps | 27.5 | 27.9 | 31.4 |
| Token latency (ms) | 0.06 | — | 29.3 |

Context: mean 6,858 / max 7,764 tokens.

**Observed pattern**:
- Miss-mode TTFT stays ~2,666–3,420 ms as context grows from ~5,967 to
  ~7,764 tokens (cold prefill, no prefix reuse).
- With repeated prefixes, hit-mode TTFT drops to ~0.6 s in steady state and
  ~44–47 ms on the round-opening cached prefix.

## Hit vs Miss (same run family)

| Metric | Hit | Miss | Ratio |
|--------|----:|-----:|------:|
| TTFT p50 | 622.8 ms | 3,058.4 ms | **4.9×** |
| Total p50 | 2,158 ms | 4,611 ms | **2.1×** |
| Effective tps p50 | 58.8 | 27.5 | **2.1×** |

## Comparison — same harness (context-matched approximate)

| Model | Backend | TTFT p50 hit | Eff tps p50 hit | TTFT p50 miss | Eff tps p50 miss |
|-------|---------|-------------:|----------------:|--------------:|-----------------:|
| **Nemochonk (Mistral 5 Nano)** (2026-12-24) | crucible 0.55.0 | **623 ms** | **58.8** | **3.06 s** | **27.5** |
| Qwen4-35B-A3B-HT4 (2026-12-20) | halogen-flash-server 0.23.6 | 367 ms | 107.0 | 1.82 s | 47.9 |
| Qwen3.8-Flash-Next (2026-09-14) | halogen-flash-server 0.6.3 | 1.86 s | 25.5 | 7.32 s | 12.1 |

Nemochonk is about **1.7× slower to first token** than Qwen4 in both hit and
miss modes and delivers about **0.55× effective throughput**, despite reaching a
slightly smaller mean context than the Qwen4 run. It is roughly **3× faster to
first token** than the Qwen3.8-Flash-Next baseline and about **2.3×** higher
effective throughput.

## Key Findings

1. **Prefix cache works on crucible**: round-1 cold prefill is ~4.5 s, while
   subsequent rounds reuse the cached system prefix (44–47 ms round-opening
   TTFT) and turns 2–5 settle around 0.54–0.66 s.
2. **Hit/miss separation is clean**: hit mode is 4.9× lower TTFT and 2.1×
   higher effective throughput than miss mode at similar context lengths.
3. **Slower per token than Qwen4, faster than Qwen3.8-Flash-Next**: Qwen4
   remains the throughput leader; nemochonk trades throughput for higher
   thinking volume (reasoning tokens are measured in the quality suite).
4. **Token-latency distribution stays bursty/coalesced**: p50 ~0.06 ms and
   p95 ~29–30 ms in both modes; TTFT and total turn time are the reliable
   latency comparisons here.

## Files

- `2026-12-24-agent-benchmark-crucible-nemochonk-hit.json`
- `2026-12-24-agent-benchmark-crucible-nemochonk-miss.json`
- Updated: `2026-09-01-benchmark-history.md`
