Implement `matches(pattern, text)` in `solution.py`, a small regular-expression
matcher returning a bool.

Pattern rules:
- `pattern` is a regex over characters; `text` is the string to test.
- Supported syntax: literal characters, `.` (matches any single character,
  including newline), quantifiers `*` (zero or more), `+` (one or more), `?`
  (zero or one) applying to the immediately preceding atom, escapes `\.`
  `\*` `\+` `\?` `\^` `\$` `\\`, and anchors `^` (only valid at the very
  start of the pattern) and `$` (only valid at the very end).
- An unanchored pattern matches if it matches any substring of `text` (search
  semantics); `^` forces the match to begin at index 0, and `$` forces it to
  end at `len(text)`.
- Empty pattern matches every text.
- Raise `ValueError` for: a quantifier with no preceding atom, consecutive
  quantifiers (`a**`), a quantifier at pattern start, a trailing backslash,
  an unknown escape, or `^`/`$` appearing unescaped anywhere other than the
  start/end anchor positions.

Do not change the function signature. Hidden tests will import `solution.py`.
Patterns may repeat quantifiers; `matches` must not take exponential time on
inputs of a few hundred characters (memoize or use an equivalent approach).
