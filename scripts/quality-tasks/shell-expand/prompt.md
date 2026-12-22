Implement `expand_args(line, env)` in `solution.py`: split a shell-like command
argument string into arguments, with quote handling, backslash escapes and
simple variable expansion. No globbing and no word splitting after expansion.

Rules:
- Unquoted whitespace separates arguments. Adjacent quoted/unquoted pieces
  concatenate into a single argument; `""` or `''` produces an empty argument.
- Single quotes `'...'` are literal until the closing `'` (backslashes and `$`
  are not special inside).
- Double quotes `"..."`: backslash escapes only `\"`, `\\` and `\$`; a
  backslash before any other character is kept literally (backslash + char).
  `$VAR`/`${VAR}` expands inside double quotes. No other escape processing.
- Unquoted: backslash escapes the next character (including whitespace, `$`,
  quotes); otherwise characters are literal.
- Expansion: `$NAME` where `NAME` matches `[A-Za-z_][A-Za-z0-9_]*`, or
  `${NAME}` with the same name rule, is replaced by `str(env[NAME])` or `""`
  when missing. A `$` not followed by a valid name or `{` is kept literally.
  Everything else (result of expansion) is kept as part of the same argument;
  no re-splitting or globbing. An unquoted variable that expands to empty still
  marks the argument present (so `$MISSING` becomes `[""]`).
- Raise `ValueError` for: unterminated single or double quote, trailing
  backslash, malformed `${...}` (missing `}`, empty name, or invalid name).

Do not change the function signature. Hidden tests will import `solution.py`.
