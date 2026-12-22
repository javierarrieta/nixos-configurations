Implement `compare_versions(a, b)` in `solution.py` following SemVer 2.0.0 precedence.

A version is `MAJOR.MINOR.PATCH`, optionally followed by `-PRERELEASE` and/or
`+BUILD`. `MAJOR`, `MINOR`, `PATCH` are non-negative integers. `PRERELEASE` and
`BUILD` are dot-separated identifiers matching `[0-9A-Za-z-]+`.

Return `-1` if `a < b`, `0` if equal precedence, `1` if `a > b`:
- Compare `MAJOR`, then `MINOR`, then `PATCH` numerically.
- A version without a prerelease has higher precedence than one with a
  prerelease when the core numbers are equal.
- Prerelease identifiers are compared left to right: numeric identifiers compare
  numerically; a numeric identifier always has lower precedence than a
  non-numeric one; non-numeric identifiers compare lexically (ASCII). If all
  compared identifiers are equal and one list is shorter, the shorter list has
  lower precedence.
- Build metadata (`+...`) is ignored for precedence.

Raise `ValueError` for a malformed version string (including an empty
prerelease identifier such as `1.0.0-`).

Do not change the function signature. Hidden tests will import `solution.py`.
