class SlidingWindowLimiter:
    def __init__(self, limit, window_seconds):
        raise NotImplementedError

    def allow(self, now):
        raise NotImplementedError
