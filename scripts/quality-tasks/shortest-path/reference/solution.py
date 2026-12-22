def _bellman_ford(edges, start, reverse=False):
    nodes = set()
    arcs = []
    for u, v, w in edges:
        nodes.add(u)
        nodes.add(v)
        if reverse:
            arcs.append((v, u, int(w)))
        else:
            arcs.append((u, v, int(w)))
    dist = {start: 0}
    for _ in range(max(0, len(nodes) - 1)):
        changed = False
        for u, v, w in arcs:
            if u in dist:
                cand = dist[u] + w
                if v not in dist or cand < dist[v]:
                    dist[v] = cand
                    changed = True
        if not changed:
            break
    return dist, arcs


def shortest_path(edges, start, end):
    edge_list = [(u, v, int(w)) for u, v, w in edges]
    if start == end:
        return 0, [start]
    dist_start, arcs = _bellman_ford(edge_list, start)
    # Detect a negative cycle reachable from start.
    for u, v, w in arcs:
        if u in dist_start and dist_start[u] + w < dist_start.get(v, float("inf")):
            raise ValueError("negative cycle reachable from start")
    if end not in dist_start:
        return None, []
    dist_to_end, _ = _bellman_ford(edge_list, end, reverse=True)
    total = dist_start[end]

    adjacency = {}
    for u, v, w in edge_list:
        adjacency.setdefault(u, []).append((v, w))

    path = [start]
    visited = {start}
    cur = start
    while cur != end:
        candidates = []
        for nxt, w in adjacency.get(cur, []):
            if nxt in visited:
                continue
            if nxt not in dist_to_end:
                continue
            du = dist_start.get(cur)
            if du is None:
                continue
            if du + w + dist_to_end[nxt] == total:
                candidates.append(nxt)
        if not candidates:
            raise ValueError("could not reconstruct shortest path")
        cur = min(candidates)
        visited.add(cur)
        path.append(cur)
    return total, path
