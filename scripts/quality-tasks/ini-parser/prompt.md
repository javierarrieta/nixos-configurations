Implement `parse_ini(text)` in `solution.py`, returning
`dict[str, dict[str, str]]` (section name -> key -> value).

Rules:
- Split input on line boundaries; strip leading/trailing whitespace on each
  line. Ignore empty lines and lines whose first non-space character is `#`
  or `;`. Inline comments are not supported.
- Section headers look like `[name]`; `name` is trimmed and must be non-empty.
  Duplicate section headers are allowed and merge into the existing section.
- A `key=value` line before any section header raises `ValueError`.
- Split key/value on the first `=`. The key is trimmed and must be non-empty.
  A duplicate key inside the same section raises `ValueError`.
- The value is trimmed. If it starts with `"`, it must be a properly quoted
  string: closing quote must be present, with only whitespace allowed after
  it, and escapes `\\`, `\"`, `\n`, `\t` are decoded; any other escape or
  unterminated quote raises `ValueError`. Otherwise the trimmed raw text is
  kept as-is (including any `=` or `#` inside it).
- Any malformed line (missing `=`, malformed section header, empty key, etc.)
  raises `ValueError`.

Do not change the function signature. Hidden tests will import `solution.py`.
