# Halogen-Flash (Qwen4-35B-A3B-HT4) on llm01 — Agent Benchmark Results (2026-12-20)

## Setup

| Item | Value |
|------|-------|
| Backend | `halogen-flash-server` 0.23.6 (dedicated Strix Halo inference engine, **not** llama.cpp) |
| Model | `qwen4-35b-a3b-ht4` (served under the stable ID `halogen-current`) |
| API | OpenAI-compatible, `http://192.168.0.29:8731/v1` |
| Hardware | AMD Strix Halo APU iGPU (126 GiB GTT) |
| Quant / KV / ctx | native `hgn` weights; bf16 KV pool 524288 positions, 8 slots, 262144 ctx; MTP drafter loaded |
| Benchmark | `scripts/agent-benchmark.py` (same harness as the 2026-09-14 halogen run) |

Live `/health` at run time reported version `0.23.6` (API and engine matched),
`slots: 8`, `slot_ctx: 262144`, `kv_pool_positions: 524288`, `kv_cache: "bf16"`,
and `drafter_default: "mtp"` with drafter weights loaded.

**Note on model knobs**: halogen still exposes no llama.cpp `ctx-size`,
`cache-type-k/v`, `cache-reuse`, or `ubatch-size` knobs. As in the 2026-09-14
run, the Cache Benchmark table cannot be populated from the agent benchmark.

## Agent Benchmark — Prefix Cache HIT (5 rounds × 5 turns)

**File**: `2026-12-20-agent-benchmark-halogen-qwen4-hit.json`

| Metric | p50 | mean | p95 |
|--------|-----|------|-----|
| TTFT (ms) | 366.6 | 375.6 | 375.8 |
| Total turn (ms) | 1,051 | 1,193 | 1,734 |
| Effective tps (TTFT-inclusive) | 107.0 | 109.5 | 148.0 |
| Token latency (ms) | 0.06 | — | 34.4 |

Context: mean 8,646 / max 10,718 tokens.

**Observed pattern**:
- Round 1 turn 1: cold prefill 1,693 ms (fresh ~6.6k ctx)
- Turns 2–5: TTFT ~362–376 ms (prefix cache hit)
- Rounds 2–5 turn 1: **TTFT ~123–154 ms** — prefix cache retained across sessions

## Agent Benchmark — Cache MISS (3 rounds × 3 turns)

**File**: `2026-12-20-agent-benchmark-halogen-qwen4-miss.json`

| Metric | p50 | mean | p95 |
|--------|-----|------|-----|
| TTFT (ms) | 1,825 | 1,827 | 2,083 |
| Total turn (ms) | 2,631 | 2,698 | 3,319 |
| Effective tps | 47.9 | 47.1 | 53.3 |
| Token latency (ms) | 0.07 | — | 33.3 |

Context: mean 7,631 / max 8,681 tokens.

TTFT scales with context: 6.6k→1.60 s, 7.6k→1.83 s, 8.6k→2.06 s ⇒ cold prefill
**~4,400–4,500 tok/s** (derived from client-side TTFT, not server timings).

## Hit vs Miss (same run family)

| Metric | Hit | Miss | Ratio |
|--------|-----|------|-------|
| TTFT p50 | 367 ms | 1,825 ms | **~5.0×** |
| Total p50 | 1,051 ms | 2,631 ms | **~2.5×** |
| Eff tps p50 | 107.0 | 47.9 | **~2.2×** |

## Comparison — fixed-script baseline (2026-09-14 halogen run)

| Model | Backend | TTFT p50 hit | Eff tps p50 hit | TTFT p50 miss | ctx reached |
|-------|---------|--------------|-----------------|---------------|-------------|
| **Qwen4-35B-A3B-HT4** (2026-12-20) | halogen-flash-server 0.23.6 | **367 ms** | **107.0** | **1.82 s** | ~8.6k mean hit / ~7.6k mean miss |
| Halogen-Flash Qwen3.8-Flash-Next (2026-09-14) | halogen-flash-server | 1.86 s | 25.5 | 7.32 s | ~8.7k mean hit / ~7.6k mean miss |

Qwen4 is **~5.0× faster to first token in cache-hit mode** and **~4.0× faster
in cache-miss mode** at near-matched context, with effective throughput ~4.2×
higher in hit mode.

## Key Findings

1. **Prefix cache works on Qwen4 too**: round-1 cold 1,693 ms → round-2+ warm
   round-open 123–154 ms; turns 2–5 settle around 362–376 ms.

2. **Cold prefill is ~4× faster than the Qwen3.8 halogen run** (miss TTFT p50
   1.82 s vs 7.32 s at ~7.6k mean context), consistent with the 35B-A3B MoE
   profile's ~3B active parameters.

3. **Decode throughput is much higher**: hit-mode effective tps p50 107.0 vs
   25.5 for Qwen3.8; miss-mode 47.9 vs 12.1.

4. **Token-latency metric is now bursty/coalesced**: p50 is ~0.06 ms and p95 is
   ~34 ms on both hit and miss. The streaming server 0.23.6 emits many SSE text
   chunks back-to-back in bursts, so the per-chunk inter-arrival p50 is not
   directly comparable to the 36 ms p50 in the 2026-09-14 run. TTFT and total
   turn time are unaffected by this caveat.

5. **Client-side context estimate still matches server counts**: mean reached
   context is ~8.6k (hit) and ~7.6k (miss), matching the 2026-09-14 harness
   shape, so the comparison is context-matched.

6. **Measurement caveat from 2026-09-14 still applies**: halogen streams thinking
   in `delta.reasoning_content`; `agent-benchmark.py` counts that field, which is
   why effective tps is meaningful here.

## Files

- `2026-12-20-agent-benchmark-halogen-qwen4-hit.json`
- `2026-12-20-agent-benchmark-halogen-qwen4-miss.json`
- Updated: `2026-09-01-benchmark-history.md`
