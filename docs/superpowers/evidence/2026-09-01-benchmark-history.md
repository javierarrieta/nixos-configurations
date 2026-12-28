# LLM Benchmark History

## Model Configurations

| Model | Params | Quant | ctx | cache-type-k/v | cache-reuse | mmproj | ubatch | Config Commit |
|-------|--------|-------|-----|----------------|-------------|--------|--------|---------------|
| Ling-3.0-flash | 124B (5.1B active MoE) | IQ4_XS | 80000 | q8_0/q8_0 | — (KDA) | no | 1024 | `5aca294` |
| Ornith-1.5-35B | 35B (3B active MoE) | Q6_K | 80000 | q8_0/q8_0 | 1024 | yes (BF16) | 1024 | `c8a0313` |
| Ornith-1.5-35B-Text | 35B (3B active MoE) | Q6_K | 80000 | q8_0/q8_0 | 1024 | no | 1024 | `c8a0313` |
| Qwen3.8-27B | 27B dense | Q4_K_M | 80000 | q8_0/q8_0 | 1024 | no | 1024 | `c8a0313` |
| Qwen3.8-27B | 27B dense | Q6_K | 80000 | q8_0/q8_0 | 1024 | no | 1024 | `a40dcf1` |
| Qwen3.5-4B | 4B | Q4_K_M | 80000 | q8_0/q8_0 | 256 | no | 1024 | `c8a0313` |
| Halogen-Flash (Qwen3.8-Flash-Next) | flash-attn Next arch (non-GGUF) | — | — | — (n/a) | — (n/a) | no | — | halogen-flash-server 0.6.3 |
| Halogen-Flash (Qwen4-35B-A3B-HT4) | 35B (3B active MoE, non-GGUF) | — (native hgn) | 262144 | bf16 (524288 pool) | — (n/a) | no | — | halogen-flash-server 0.23.6 (`8aea499`) |
| Crucible (Mistral 5 Nano / NemoChonk-Nano-95B-A7B) | 95B (A7B, non-GGUF) | — (packed native) | 262144 | — (n/a) | — (n/a) | built-in vision tower | — | crucible 0.55.0 (`74b8fd1`) |

## Cache Benchmark Results (2-turn, 8k target tokens)

| Date | Model | Config Commit | Prefill tok/s | Cache Speedup | TTFT Speedup | Cache Retained |
|------|-------|---------------|---------------|---------------|--------------|----------------|
| 2026-08-28 | Ling-3.0-flash | `01c0177` | 348 | 0x | 0x | no (KDA) |
| 2026-08-28 | Ornith-1.5-35B | `01c0177` | 889 | 28.5x | 27.3x | yes |
| 2026-08-30 | Qwen3.8-27B Q6_K | `a40dcf1` | 166 | 15.4x | 15.6x | yes |
| 2026-09-01 | Ornith-1.5-35B (mmproj) | `c8a0313` | 376 | 2.0x | 2.0x | no |
| 2026-09-01 | Ornith-1.5-35B-Text | `c8a0313` | 905 | 28.9x | 27.2x | yes |
| 2026-09-01 | Qwen3.8-27B Q4_K_M | `c8a0313` | 155 | 26.1x | 25.8x | yes |

## Agent Benchmark Results (8 turns, ~7k system prompt, cache-hit mode)

| Date | Model | Config Commit | TTFT p50 | TTFT p95 | Eff Tps p50 | Token Lat p50 |
|------|-------|---------------|----------|----------|-------------|---------------|
| 2026-08-28 | Ling-3.0-flash | `01c0177` | 11.8s | 14.5s | 4.1 | 24.4ms |
| 2026-08-28 | Ornith-1.5-35B | `01c0177` | 12.0s | 15.2s | 4.1 | 24.4ms |
| 2026-08-30 | Qwen3.8-27B Q6_K | `a40dcf1` | 60.0s | 79.4s | 0.8 | 108.6ms |
| 2026-09-01 | Ornith-1.5-35B (mmproj) | `c8a0313` | 14.0s | 18.9s | 3.1 | 19.7ms |
| 2026-09-01 | Ornith-1.5-35B-Text | `c8a0313` | 14.7s | 18.4s | 4.3 | 19.7ms |
| 2026-09-01 | Qwen3.8-27B Q4_K_M | `c8a0313` | 65.2s | 85.9s | 0.7 | 82.6ms |
| 2026-09-14 | Halogen-Flash (Qwen3.8-Flash-Next) | — | 1.86s | 1.97s | 25.5 | 36.3ms |
| 2026-12-20 | Halogen-Flash (Qwen4-35B-A3B-HT4) | `8aea499` | 0.37s | 0.38s | 107.0 | 0.06ms* |
| 2026-12-24 | Crucible (Mistral 5 Nano / nemochonk) | `74b8fd1` | 0.62s | 2.40s | 58.8 | 0.06ms* |
| 2026-12-28 | Crucible 0.62.0 (Mistral 5 Nano / nemochonk) | `bb76cba` | 0.58s | 0.66s | 63.9 | 0.04ms* |

## Key Findings

1. **Ling-3.0-flash KDA architecture**: `cache_reuse` fundamentally incompatible (`llama_memory_can_shift` returns false). Context checkpoints (`--ctx-checkpoints`) don't help — TTFT scales linearly with message count.

2. **Ornith with mmproj**: multimodal projector disables cache_reuse at server level (`server-context.cpp:1179`). Use `Ornith-1.5-35B-Text` (no mmproj) for text agents.

3. **Qwen3.8-27B**: 4-5x slower than Ornith across all metrics regardless of quantization (Q6_K vs Q4_K_M). Dense 27B architecture bottlenecked by memory bandwidth.

4. **ubatch-size 1024 vs 4096**: 4096 caused 3-7% TTFT regression and 13% prefill regression on this APU. Reverted to 1024.

5. **Agent benchmark TTFT scales linearly** because it varies task content each turn, invalidating prefix cache. Real agent use with stable system prompt prefix gets the full cache benefit.

6. **Halogen-Flash (2026-09-14)** is not benchmarkable in the Cache table above: `halogen-flash-server` returns only `prompt_tokens`/`completion_tokens`/`total_tokens` — no llama.cpp `timings` (`prompt_ms`, `cache_n`), so prefill tok/s and cache-retention cannot be derived. Its prefix-cache benefit is visible only via TTFT (cold 6.7 s vs warm 83 ms on a repeat). Agent-mode results are in `2026-09-14-halogen-flash-benchmark.md`.
7. **Halogen-Flash Qwen4 (2026-12-20)** keeps prefix caching and is much faster than the Qwen3.8 profile at matched context: hit TTFT p50 0.37 s vs 1.86 s, miss TTFT p50 1.82 s vs 7.32 s, effective tps p50 107.0 vs 25.5. The per-token latency p50 (`*`) is ~0.06 ms because server 0.23.6 emits many SSE chunks in back-to-back bursts; p95 is ~34 ms. Full results: `2026-12-20-halogen-qwen4-benchmark.md`.
8. **Crucible Nemochonk (2026-12-24)** retains prefix caching: hit TTFT p50 0.62 s (warm round-open 44–47 ms; cold first turn 4.55 s), miss TTFT p50 3.06 s, effective tps p50 58.8 hit / 27.5 miss. It is slower than Qwen4 (~1.7× TTFT, ~0.55× effective tps) and faster than Qwen3.8-Flash-Next (~3× faster hit TTFT) at similar context. Full results: `2026-12-24-crucible-nemochonk-benchmark.md`; quality results: `2026-12-24-crucible-nemochonk-quality-benchmark.md`.
9. **Crucible 0.62.0 Nemochonk (2026-12-28)** improves hit mode across the board vs 0.55.0 at matched context: TTFT p95 0.66 s (−73%), total turn p50 1.34 s (−38%), effective tps p50 63.9 (+9%), cold prefill halved (2.29 s vs 4.55 s). Miss mode is faster to first token (−16%) but lower effective tps (−24%) — one 3×3 run, re-measure before treating the decode regression as real. The rollout itself hit a `crucible-pull` restart storm (300 s handoff wait < ~345 s engine activation; 17 engine kills before manual stop). Full results: `2026-12-28-crucible-nemochonk-benchmark.md`.
