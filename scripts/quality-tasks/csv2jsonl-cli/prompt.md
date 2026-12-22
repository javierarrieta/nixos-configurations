Implement the command-line tool in `convert.py`.

Usage: `python3 convert.py INPUT.csv OUTPUT.jsonl`

- Read a well-formed CSV with a header row (do not worry about ragged rows).
- Write one JSON object per non-blank data row to OUTPUT.jsonl. Each object maps
  every header name to the row's value **as a string**. Use the `csv` module so
  quoted fields containing commas or newlines are handled correctly. Skip
  completely blank lines / rows whose fields are all empty strings.
- A header-only input produces an empty OUTPUT.jsonl.
- If INPUT.csv does not exist, print an error message to stderr and exit with
  status 2 without creating OUTPUT.jsonl.

Do not change the module filename `convert.py`. Hidden tests run it as a
subprocess.
