Implement `IntervalSet` in `solution.py`: a set of half-open integer intervals
`[start, end)` that stay disjoint, sorted and merged.

Required API:
- `IntervalSet(intervals=())`: accept an iterable of `(start, end)` pairs.
  `start == end` is ignored; `start > end` raises `ValueError`.
- `intervals`: property returning a new list of `(start, end)` tuples sorted by
  start. Mutating the returned list must not affect the set.
- `add(start, end)`: add `[start, end)`, merging any overlapping **or adjacent**
  intervals (so `[1,2)` plus `[2,3)` becomes `[1,3)`). `start == end` is a
  no-op; `start > end` raises `ValueError`. Mutates the set in place.
- `remove(start, end)`: remove `[start, end)`, splitting or trimming existing
  intervals as needed. `start == end` is a no-op; `start > end` raises
  `ValueError`. Mutates the set in place.
- `contains(x)`: return True iff `x` satisfies `start <= x < end` for some
  interval (end exclusive).

Do not change the class, method or property names. Hidden tests will import
`solution.py`. Sequences of hundreds of `add`/`remove` operations must finish
quickly.
