# Quality benchmark tasks

Each subdirectory is one task for `scripts/agent-quality-benchmark.py`.
The agent under test never sees `tests/` or `reference/`.

```
<task-id>/
  prompt.md          # the full prompt handed to the agent (keep it fair and explicit)
  meta.json          # optional: timeout_s, grade_timeout_s, test_command
  starter/           # copied into an empty temp workspace before the agent runs
  reference/         # files copied over starter/ to validate the grader (not shown to agent)
  tests/             # hidden tests copied into _hidden_tests/ after the agent exits
```

Defaults: grader runs `python3 -m unittest discover -s _hidden_tests -t . -v`
and passes iff that exits 0. A custom grader can be set in `meta.json` via
`test_command` (string is run through bash).

## Validating tasks

```bash
python3 scripts/agent-quality-benchmark.py self-test
```

Every task must fail on `starter/` and pass on `reference/`. Add tasks that
mirror real failures you care about; check that the prompt states the exact API
the hidden tests exercise, otherwise the grader is measuring guessing rather
than model quality.

## Standardized suite: BigCodeBench-Hard

The hand-authored tasks above are useful for targeted regressions, but they
saturate (16/22 are ceiling tasks). For a standard, externally comparable
suite use **BigCodeBench-Hard** through
`scripts/import-bigcodebench-hard.py`: it materializes the pinned
`bigcode/bigcodebench-hard` dataset into the same task layout, with canonical
prompts/tests/reference solutions unchanged and grading via BigCodeBench's own
`untrusted_check()`. It is stored outside this repo by default
(`~/.cache/qbench/quality-tasks-bcb-hard`). See
`scripts/bigcodebench-hard/README.md` for setup, the 146/148 validated subset,
and the exact fish commands.

## Running a paired comparison

Only one halogen profile is loaded on llm01 at a time, so run each arm against
the loaded endpoint, keeping the flags identical (especially `--thinking`):

```bash
python3 scripts/agent-quality-benchmark.py run --label qwen4 \
    --thinking high --replicas 3 --out /tmp/qbench-qwen4.json

# switch llm01 modelProfile, wait for /health to show the new profile, then:
python3 scripts/agent-quality-benchmark.py run --label qwen38 \
    --thinking high --replicas 3 --out /tmp/qbench-qwen38.json

python3 scripts/agent-quality-benchmark.py compare \
    /tmp/qbench-qwen4.json /tmp/qbench-qwen38.json
```

Runs are stochastic (pi does not set a sampling temperature and halogen
defaults to temperature 1.0), so use replicas >= 3 and 30+ paired runs before
trusting a pass@1 difference. `--resume` continues an interrupted run from its
JSON file. The per-task pi timeout defaults to 600 s; a task's `meta.json` can
override it with `timeout_s` (the hard `shortest-path` task allows 900 s because
a correct solution can take several minutes of thinking).

## Method notes (aligned with 2026 evaluation practice)

- **Multiple independent runs per task.** `run --replicas m` gives m attempts per
task. `compare` reports pooled pass@1, run-to-run SD of per-replica resolution
rates, and the pass@k (at least one of k attempts succeeds) / pass^k (all k
attempts succeed) envelope. Agent evaluations show meaningful variance even at
temperature 0 ("On Randomness in Agentic Evals", arXiv:2602.07150), so one run
per task cannot separate small effects; prefer m >= 3 for decisions.
- **Paired statistics.** Discordant task/run pairs are tested with exact
McNemar; pass@1 uses Wilson 95% CIs; both-pass runs get paired bootstrap 95%
CIs for wall-clock and reasoning-token deltas. 30+ paired runs are the minimum
for ~10pp effects.
- **Task hygiene.** `self-test` proves every starter fails and every reference
passes. Hidden suites include regression (pass2pass) and feature (fail2pass)
cases for repository-style tasks; every assertion must follow from `prompt.md`.
- **Contamination / held-out sets.** Once merged, these tasks are public and
future models may train on them. For decisions, pass `--tasks-dir` pointing at
a private held-out task directory outside this repo and rotate tasks. Each run
stores a `suite_fingerprint`, and `compare` warns when arms used different
suites or thinking settings.
- **Isolation.** `pi`'s bash tool runs as the invoking user on the host; for
high-stakes runs run the harness in a dedicated container/user that cannot read
the task sources. The harness already disables extensions/skills/context files
and sessions.
- **Randomization.** `--shuffle-seed N` randomizes task order per arm to reduce
time/load drift correlation.
- **Difficulty calibration.** Task-level results are labelled `informative`,
`ceiling` or `floor`; watch the ceiling/floor counts as models improve and
replace saturated tasks.
