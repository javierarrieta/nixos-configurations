from collections import OrderedDict


class TTLCache:
    def __init__(self, capacity, ttl_seconds):
        if ttl_seconds <= 0:
            raise ValueError("ttl_seconds must be positive")
        self.capacity = capacity
        self.ttl_seconds = ttl_seconds
        self._data = OrderedDict()
        self._last_now = None

    def _check_now(self, now):
        if self._last_now is not None and now < self._last_now:
            raise ValueError("now must be non-decreasing")
        self._last_now = now

    def _purge(self, now):
        expired = [key for key, (_value, expires_at) in self._data.items() if expires_at <= now]
        for key in expired:
            del self._data[key]

    def get(self, key, now):
        self._check_now(now)
        self._purge(now)
        if key not in self._data:
            return None
        self._data.move_to_end(key)
        return self._data[key][0]

    def put(self, key, value, now):
        self._check_now(now)
        self._purge(now)
        if self.capacity <= 0:
            return
        if key in self._data:
            self._data.move_to_end(key)
        self._data[key] = (value, now + self.ttl_seconds)
        if len(self._data) > self.capacity:
            self._data.popitem(last=False)
