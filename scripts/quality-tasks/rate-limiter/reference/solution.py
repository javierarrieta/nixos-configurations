from collections import deque


class SlidingWindowLimiter:
    def __init__(self, limit, window_seconds):
        if limit <= 0:
            raise ValueError("limit must be positive")
        if window_seconds <= 0:
            raise ValueError("window_seconds must be positive")
        self.limit = limit
        self.window_seconds = window_seconds
        self._allowed = deque()
        self._last_now = None

    def allow(self, now):
        if self._last_now is not None and now < self._last_now:
            raise ValueError("now must be non-decreasing")
        self._last_now = now
        cutoff = now - self.window_seconds
        while self._allowed and self._allowed[0] <= cutoff:
            self._allowed.popleft()
        if len(self._allowed) < self.limit:
            self._allowed.append(now)
            return True
        return False
