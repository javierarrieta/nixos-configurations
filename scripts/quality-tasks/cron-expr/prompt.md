Implement `cron_matches(expr, dt)` in `solution.py`, a 5-field cron matcher.

`expr` has five whitespace-separated fields: minute (0-59), hour (0-23),
day-of-month (1-31), month (1-12), day-of-week (0-6, Sunday = 0, Saturday = 6).
`dt` is a `datetime.datetime`. Month and day-of-week fields also accept
case-insensitive three-letter names (`jan`..`dec`, `sun`..`sat`).

Field syntax (comma-separated items allowed in every field):
- `*` — any value in the field range (unrestricted)
- a single value, a name, or an inclusive range `a-b` (names allowed; `a <= b`)
- `*/n` or `a-b/n` — step `n` (positive integer) over the range
- A bare value with a step (`a/n`) is invalid. Ranges may not wrap.

Matching:
- minute, hour and month must match.
- Day fields: if both day-of-month and day-of-week are restricted (neither is
  exactly `*`), the day matches when **either** one matches; otherwise both
  day fields must match.
- The day-of-week of `dt` uses the cron numbering (Sunday = 0, Monday = 1,
  ..., Saturday = 6).

Raise `ValueError` for a wrong number of fields, out-of-range values, a range
with start > end, a non-positive or non-numeric step, an unknown name, or any
malformed field/list item.

Do not change the function signature. Hidden tests will import `solution.py`.
