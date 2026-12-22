Implement `shortest_path(edges, start, end)` in `solution.py`.

`edges` is an iterable of `(u, v, weight)` triples: a directed edge from node
string `u` to node string `v` with integer `weight` (weights can be negative;
parallel edges are allowed and all are considered).

Return `(distance, path)`:
- `path` is a list of node strings from `start` to `end` inclusive (a simple
  path with no repeated nodes).
- If `start == end`, return `(0, [start])`.
- If `end` is unreachable from `start`, return `(None, [])`.
- If multiple shortest paths exist, return the lexicographically smallest node
  sequence (compare lists of strings element by element).
- If any negative-weight cycle is reachable from `start`, raise `ValueError`
  whose message contains `"negative cycle"`.

Do not change the function signature. Hidden tests will import `solution.py`.
Graphs may have dozens of nodes and hundreds of edges; use a polynomial-time
algorithm.
