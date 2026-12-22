# Halogen-Flash (Qwen4-35B-A3B-HT4) — reasoning_effort level mapping (2026-12-22)

## Setup

| Item | Value |
|------|-------|
| Backend | `halogen-flash-server` 0.23.6 (API and engine matched per `/health`) |
| Model | `qwen4-35b-a3b-ht4` served as `halogen-current` |
| API | `http://192.168.0.29:8731/v1/chat/completions` |
| Probe | `scripts/halogen-reasoning-probe.py` (same run family) |
| Decoding | `temperature: 0` (greedy), `max_tokens: 4096`, single sample per cell |
| Endpoint state | `/health` during run: `slots: 8`, `in_flight: 3`, `queued: 0`, `thinking_control: true` |

Live `/health` reported `reasoning_effort_default: "high"` and
`reasoning_effort_values: ["high","low","max","medium","minimal","none","off","xhigh"]`.
`thinking_control` is true and the supported-parameter list includes
`reasoning_effort`, `enable_thinking`, and the `max_thinking_tokens` /
`thinking_budget_tokens` aliases.

## Method

Three prompts were sent once per level at greedy decoding: a bat-and-ball
arithmetic question, a three-switches logic puzzle, and a Python
closure/generator trace. The request body is identical except for the optional
`reasoning_effort` field. `max_tokens` was 2048 for bat_and_ball and
three_switches and 4096 for python_trace; within a prompt it was constant
across levels, so level comparisons are like-for-like. The probe records
reasoning-token counts (the
response's `completion_tokens_details.reasoning_tokens`, plus
`reasoning_content` length) and the SHA-256 prefixes of reasoning and content.

Byte-identical reasoning and content across two levels is evidence that the
server maps both names to the same effort tier, not two distinct budgets.
A single greedy sample cannot prove the tiers' relative budget sizes in
general; it does prove the names alias.

## Results

Reasoning tokens (from `completion_tokens_details.reasoning_tokens`) by level:

| Sent `reasoning_effort` | bat_and_ball | three_switches | python_trace |
|---|---|---|---|
| omitted | 44 | 65 | 472 |
| `off` | 0 | 0 | 0 |
| `none` | 0 | 0 | 0 |
| `minimal` | 5 | 61 | 230 |
| `low` | 5 | 61 | 230 |
| `medium` | 44 | 65 | 472 |
| `high` | 44 | 65 | 472 |
| `xhigh` | 44 | 82 | 385 |
| `max` | 44 | 82 | 385 |

Collapsed tiers (all pairs verified byte-identical in both `reasoning_content`
and `content`, same SHA-256 prefix on every prompt):

| Tier | Server values | pi level names that reach it |
|------|---------------|------------------------------|
| T1 | `off`, `none` | `off` (via `thinkingLevelMap.off = "none"`) |
| T2 | `minimal`, `low` | `minimal`, `low` |
| T3 | `medium`, `high` (also the default when omitted) | `medium`, `high` |
| T4 | `xhigh`, `max` | `xhigh`, `max` |

Isolated observations:

- **Omitted == medium == high** byte-for-byte on the python_trace prompt too
  (`completion=889`, `reasoning_chars=1371`, `r_sha=00ce400963`), so the
  advertised default `"high"` is tier T3.
- **pi `off` does disable thinking**: `off` → `"none"` returned
  `reasoning_tokens = 0` on all three prompts.
- **`xhigh`/`max` is not a monotonic "think more" knob**: it emitted *fewer*
  reasoning tokens than `medium`/`high` on the Python trace (385 vs 472) and
  more on the three-switches puzzle (82 vs 65).
- **Correctness on this 3-prompt probe was identical at every tier**,
  including `off`; the probe measures the knob mapping, not model quality.

## Implications for pi on llm01

- `modules/home-manager/pi/default.nix` passes `off` as `"none"` and
  `xhigh`/`max` through; `minimal`, `low`, `medium`, and `high` pass through
  unmapped. Those names are the server's own, so the mapping above is what pi
  actually gets.
- Commit `50fdb34` raised `defaultThinkingLevel` from `medium` to `high`.
  On the active Qwen4 profile those two names are the same server tier, so
  that change is a no-op for requests; it cannot explain a perception that
  Qwen4 "thinks more".
- The only effort tiers beyond the default are T2 (`minimal`/`low`, less
  thinking) and T4 (`xhigh`/`max`, not strictly more thinking). Any quality
  comparison must fix `reasoning_effort` explicitly on both arms.

## Files

- `scripts/halogen-reasoning-probe.py`
- `docs/superpowers/evidence/2026-12-22-halogen-qwen4-reasoning-effort-mapping.md`
