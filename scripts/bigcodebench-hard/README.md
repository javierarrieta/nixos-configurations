# BigCodeBench-Hard standardized suite

`scripts/import-bigcodebench-hard.py` materializes the standardized
**BigCodeBench-Hard** suite (`bigcode/bigcodebench-hard`, split `v0.1.4`,
revision `298d2cc7b96612e15e47313c3603ee124cee0c1f`, 148 tasks) into the
layout used by `scripts/agent-quality-benchmark.py`. No prompts or tests are
written by hand: prompts, hidden tests, and reference solutions are the
canonical dataset content, wrapped only with the harness's `solution.py`
convention and a `meta.json` provenance record.

The default output is outside this repository (`~/.cache/qbench/quality-tasks-bcb-hard`)
because BigCodeBench is a public benchmark with public tests and fake credential
literals in some test fixtures. Use `--out` to choose another location.

## Dataset and grading

- **Dataset:** `bigcode/bigcodebench-hard`, split `v0.1.4`, pinned to HF commit
  `298d2cc7b96612e15e47313c3603ee124cee0c1f`; full rows SHA-256 is checked on
  every import.
- **Prompt variant:** default `instruct` (the standard chat/instruct track).
  It includes the exact starting signature, plus one harness line telling the
  agent to write the implementation to `solution.py`. `--variant complete` is
  available for the docstring/code-completion track.
- **Grading:** each task's `tests/run_grader.py` calls BigCodeBench's own
  `bigcodebench.eval.untrusted_check()` (v0.2.5) so timeout, resource guard,
  and special-oracle semantics match the official evaluator. The canonical
  `TestCases` code is used unchanged.
- **License:** BigCodeBench is Apache-2.0
  (https://github.com/bigcode-project/bigcodebench).

## Environment setup (workspace precedent)

The pinned nixpkgs no longer ships `python310`, so this workspace used `uv` to
provision CPython 3.10 (the interpreter used by the official BigCodeBench
evaluation image) and installed the pinned evaluation dependencies:

```fish
uv venv /home/coder/qbench-bcb-env --python 3.10 --seed
set -x SSL_CERT_FILE /etc/ssl/certs/ca-bundle.crt
/home/coder/qbench-bcb-env/bin/pip install -r scripts/bigcodebench-hard/requirements-eval.txt
/home/coder/qbench-bcb-env/bin/pip install -r scripts/bigcodebench-hard/requirements-bigcodebench.txt
/home/coder/qbench-bcb-env/bin/pip install --no-deps bigcodebench==0.2.5
/home/coder/qbench-bcb-env/bin/pip install 'setuptools<80'
/home/coder/qbench-bcb-env/bin/python -c 'import nltk; nltk.download("punkt", download_dir="/home/coder/qbench-bcb-env/nltk_data"); nltk.download("stopwords", download_dir="/home/coder/qbench-bcb-env/nltk_data")'
```

Deviations from the upstream pins, all documented in this repo:

- `scikit-image==0.19.3` instead of `0.18.0` in `requirements-eval.txt`:
  0.18.0 has no cp310 wheel and fails to build from source under modern pip.
- `setuptools<80` is required because `numba==0.55.0` still imports
  `pkg_resources`, which setuptools 80+ removed.
- NLTK `punkt` and `stopwords` corpora are required by `bcb-177` and `bcb-655`.
- On NixOS the venv's binary wheels need the store's shared libraries on
  `LD_LIBRARY_PATH` (`zlib`, `gcc-*-lib` for `libstdc++`, `expat`). The grader
  runner sets `SSL_CERT_FILE`/`REQUESTS_CA_BUNDLE` to certifi for HTTPS tasks.

## Generate the suite and run

Fish-friendly commands for the current workspace:

```fish
# Default Instruct suite; exclude the two external-network tasks below.
python3 scripts/import-bigcodebench-hard.py --force --exclude bcb-101,bcb-590

set -x QBENCH_GRADER_PYTHON /home/coder/qbench-bcb-env/bin/python
set -x LD_LIBRARY_PATH /nix/store/lw86vj9kfwgvlivg3p8qg2nibpmhmsl9-zlib-1.3.2/lib:/nix/store/604gsr59rj7dzd0nrhp143rpvf7gyiaz-gcc-15.3.0-lib/lib:/nix/store/zll7d60y47v831x1rldvw9ql2dgz2x9y-expat-2.11.0/lib $LD_LIBRARY_PATH

# Verify every starter fails and every reference passes.
python3 scripts/agent-quality-benchmark.py self-test \
  --tasks-dir ~/.cache/qbench/quality-tasks-bcb-hard

# Paired run against the loaded endpoint (same flags as the custom suite).
python3 scripts/agent-quality-benchmark.py run \
  --label nemochonk-bcb-instruct \
  --tasks-dir ~/.cache/qbench/quality-tasks-bcb-hard \
  --thinking high --replicas 3 --shuffle-seed 20261224 \
  --out /tmp/qbench-bcb-nemochonk.json
```

Without the `LD_LIBRARY_PATH` export, binary wheels fail to import with missing
`libz.so.1` / `libstdc++.so.6` on this NixOS workspace. If the Nix store paths
differ, locate them with `ls -d /nix/store/*-zlib-*/lib` etc.

## Known environment exclusions

`self-test` passes on **146 of 148** tasks in this workspace. Two canonical
tasks depend on external network services and fail their own reference
solutions here:

- `bcb-101` — reference fetches `http://lib.stat.cmu.edu/datasets/boston` live;
  the host is unreachable from this workspace (connect timeout).
- `bcb-590` — reference fetches `https://en.wikibooks.org/wiki/Main_Page` with
  Python's default urllib User-Agent; Wikimedia returns HTTP 403 from this
  host.

The importer keeps all 148 by default; pass `--exclude bcb-101,bcb-590` to
materialize the validated 146-task suite. Re-run without exclusions on a
network where those hosts respond successfully.
