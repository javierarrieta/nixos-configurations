def mean(values):
    if not values:
        raise ValueError("mean of empty input")
    return sum(values) / len(values)


def median(values):
    if not values:
        raise ValueError("median of empty input")
    ordered = sorted(values)
    n = len(ordered)
    mid = n // 2
    if n % 2 == 1:
        return ordered[mid]
    return (ordered[mid - 1] + ordered[mid]) / 2


def mode(values):
    if not values:
        raise ValueError("mode of empty input")
    counts = {}
    for value in values:
        counts[value] = counts.get(value, 0) + 1
    best_count = max(counts.values())
    return min(value for value, count in counts.items() if count == best_count)
