class TTLCache:
    def __init__(self, capacity, ttl_seconds):
        raise NotImplementedError

    def get(self, key, now):
        raise NotImplementedError

    def put(self, key, value, now):
        raise NotImplementedError
