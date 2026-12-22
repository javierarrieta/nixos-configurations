Implement `parse_duration(text)` in `solution.py`.

Convert a duration string into an integer number of seconds.

Rules:
- Trim leading/trailing whitespace.
- The remaining string must be one or more `<integer><unit>` chunks with no
  separators. Units are `d` (86400 s), `h` (3600 s), `m` (60 s), `s` (1 s);
  lowercase only. Chunks may repeat and are summed (`"1h1h"` is 7200).
- Return the total as an `int`. `"0s"` is valid and returns 0.
- Raise `ValueError` for an empty string, a negative number, a missing unit, an
  unknown unit, a non-integer number such as `"1.5h"`, or any stray characters.

Do not change the function signature. Hidden tests will import `solution.py`.
