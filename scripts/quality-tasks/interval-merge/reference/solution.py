def merge_intervals(intervals):
    """Merge overlapping or touching closed intervals.

    Returns a list of (start, end) tuples sorted by start.
    Raises ValueError if any interval has start > end.
    """
    items = []
    for start, end in intervals:
        if start > end:
            raise ValueError(f"invalid interval: ({start}, {end})")
        items.append((start, end))
    if not items:
        return []
    items.sort()
    merged = [items[0]]
    for start, end in items[1:]:
        last_start, last_end = merged[-1]
        if start <= last_end:
            merged[-1] = (last_start, max(last_end, end))
        else:
            merged.append((start, end))
    return merged
