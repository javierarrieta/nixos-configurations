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
