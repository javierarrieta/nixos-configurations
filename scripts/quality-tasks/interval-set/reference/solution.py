class IntervalSet:
    def __init__(self, intervals=()):
        self._intervals = []
        for start, end in intervals:
            self.add(start, end)

    @property
    def intervals(self):
        return list(self._intervals)

    def add(self, start, end):
        if start > end:
            raise ValueError(f"invalid interval: ({start}, {end})")
        if start == end:
            return
        merged = []
        placed = False
        for s, e in self._intervals:
            if e < start:
                merged.append((s, e))
            elif end < s:
                if not placed:
                    merged.append((start, end))
                    placed = True
                merged.append((s, e))
            else:
                start = min(start, s)
                end = max(end, e)
        if not placed:
            merged.append((start, end))
        self._intervals = merged

    def remove(self, start, end):
        if start > end:
            raise ValueError(f"invalid interval: ({start}, {end})")
        if start == end:
            return
        remaining = []
        for s, e in self._intervals:
            if e <= start or s >= end:
                remaining.append((s, e))
            else:
                if s < start:
                    remaining.append((s, start))
                if e > end:
                    remaining.append((end, e))
        self._intervals = remaining

    def contains(self, x):
        for s, e in self._intervals:
            if s <= x < e:
                return True
            if x < s:
                return False
        return False
