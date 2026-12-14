# Agent Benchmark

Script: `agent-benchmark.py`

Simulates opencode-style agent sessions: multi-message conversations (system +
user/assistant/tool-result history) whose context grows monotonically to a
target size (default 80k tokens), then measures TTFT, per-turn latency,
effective tps, and per-token latency consistency.

## Arguments

- `--model` (required): Model identifier (`llama.cpp`, `ollama://name`, `openai://name`)
- `--base-url`: API base URL (e.g. `http://llm01:8080` for llama.cpp, `http://localhost:11434` for Ollama)
- `--model-name`: Override model name sent to API
- `--rounds`: Number of agent sessions (default 5). Each session resets context.
- `--turns-per-round`: Turns per session (default 8). Context grows each turn.
- `--provider`: Provider selection (`auto`, `ollama`, `llamacpp`, `openai`)
- `--api-key`: API key for cloud providers
- `--context-size`: Target context tokens the session grows to (default 80000)
- `--cache-mode`: `hit` (append-only prefix — KV cache reuse, like real opencode) or `miss` (unique prefix per turn — full re-prefill floor)
- `--json`: Output results as JSON

## How context growth works

Per session:

1. System prompt (~313 tok, opencode-like: role, tools, workspace)
2. Each turn appends: user task + assistant reply + fake tool result
3. Tool-result budget per turn = `(context-size - system - tasks) / turns-per-round` (~10.2k/turn at defaults)
4. Final turn's request is ~72k tok; final accumulated context ~82k ≈ target

## Cache modes

- `hit`: identical system + append-only history → exercises the server's KV/prefix
  cache. TTFT after turn 1 should drop sharply on llama.cpp. This is what real
  opencode sessions experience.
- `miss`: injects a per-turn nonce into the system prompt → every request is a
  full re-prefill. Run both modes: the TTFT gap between them IS the prefix-cache
  benefit at that context size.

Example:

```bash
python3 scripts/agent-benchmark.py --model llama.cpp --base-url http://llm01:8080 --cache-mode hit --json
python3 scripts/agent-benchmark.py --model llama.cpp --base-url http://llm01:8080 --cache-mode miss --json
```

## Output

Without `--json`, prints a per-round table: round, turns, final prompt tokens,
final accumulated tokens, TTFT (ms), per-turn latency (min/avg/max ms), effective
TPS, and per-token latency std (consistency). With `--json`, prints one JSON
object per round for parsing.

## Interpreting results

- **TTFT in hit mode**: real opencode path. If it stays high across turns, the
  server is not reusing the KV/prefix cache (likely `--no-cache-kv` / no flash-
  attention in the llama.cpp server).
- **hit vs miss gap**: the TTFT difference is the prefix-cache benefit at that
  context size. A large gap = cache is working; a flat gap = cache is disabled.
- **Per-token latency std**: low variance = steady streaming; spikes mark KV-cache
  misses or re-prefills (common in miss mode).
- **Effective TPS**: tokens/sec after TTFT; drops as context grows without cache.

---

# scan-log-report

Script: `scan-log-report.mjs` (no dependencies; reads local files only, never the network)

Computes the phase-1 acceptance gate of the pi classifier/taint-routing design over pi session
JSONL. The detector appends `secret-routing.scan` and `secret-routing.adjudicate` custom entries
to every session; this reads them and prints the five criteria with their thresholds.

```sh
./scan-log-report.mjs                      # defaults to $HOME/.pi/agent/sessions
./scan-log-report.mjs --gate path/to/dir   # exit 1 unless every criterion passed
./scan-log-report.mjs --gate --allow-malformed path/to/dir  # forgive a corrupted line, naming it
./scan-log-report.mjs --json               # machine-readable
./scan-log-report.mjs --labels labels.json # feed back the false-positive verdicts
```

`labels.json` is a JSON object mapping `"<session path>#<entry id>"` (or a bare entry id, where
ids do not collide across the sessions read) to `"fp"` or `"tp"`. The false-positive rate is a
human judgement about a `verdict: "secret"` adjudication, so an unlabelled sample is reported as
**unmeasured, never as zero**. Run without `--labels` first: it prints the secret verdicts to
review — newest first, with the signal that tripped the prefilter and the provider the result
would have gone to — and the keys to label them by.

Three things the report deliberately does not treat as a pass. `--gate` fails closed: an
`unmeasured`, `insufficient sample` or `no data` criterion exits 1, because a rate nobody measured
is not a rate that passed; so does a malformed session line, because the line that could not be
parsed may be the vetoed scan criterion 4 needed to see; and so does a session file that could not
be read. `--allow-malformed` forgives a malformed line — naming the file on stderr — for a log
that cannot be repaired, and does not forgive a read error. And a secret verdict answered from the
verdict memo is not a second observation — re-reading one file four times is one judgement, so
cached verdicts are excluded from the false-positive denominator and from the sample, and reported
separately. Identical content read in **separate sessions** still counts again: the memo is per
session and no content digest is logged.

Criterion 4 counts the six named credential signals (`private-key`, `age-key`, `aws-key-id`,
`github-token`, `slack-token`, `k3s-token`). Assignment-shaped names (`password-assignment`,
`token-assignment`, `secret-assignment`, `passwd`, `api-key`), `authorization-header` and
`bearer-token` (they match prose as readily as a key), `ssh-public-key` (a public key carries no
secret) and bare `high-entropy` runs (every sops ciphertext run) are not counted — a veto that
discards only those reports `pass`, which is §2b row 4's stated blind spot.

Design doc: `docs/superpowers/specs/2026-12-10-pi-classifier-taint-routing-design.md`, §2b.
Its writer↔reader contract is under test in `pi-secret-guard-tests.mjs`.
