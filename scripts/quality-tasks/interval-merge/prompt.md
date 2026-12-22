Implement `merge_intervals(intervals)` in `solution.py`.

Merge overlapping or touching closed intervals. The function takes an iterable
of `(start, end)` pairs, returns a list of merged `(start, end)` tuples sorted
by start, and raises `ValueError` if any interval has `start > end`.

Example: `merge_intervals([(1, 3), (2, 6), (8, 10)]) == [(1, 6), (8, 10)]`.
Touching intervals merge: `[(1, 2), (2, 3)] -> [(1, 3)]`.
Empty input returns `[]`.

Do not change the function signature. Hidden tests will import `solution.py`.
