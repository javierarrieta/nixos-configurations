Implement `TTLCache` in `solution.py`: an LRU cache whose entries expire after
a fixed TTL, using a caller-supplied monotonic timestamp.

Required API:
- `TTLCache(capacity, ttl_seconds)`: raise `ValueError` if `ttl_seconds <= 0`.
  If `capacity <= 0`, the cache stores nothing (`get` always returns `None`,
  `put` is a no-op).
- `get(key, now)`: purge expired entries first, then return the value if the
  key is live and mark it most recently used, else return `None`.
- `put(key, value, now)`: purge expired entries first (expired entries must not
  consume capacity), insert or update the key with expiry `now + ttl_seconds`,
  mark it most recently used, and evict the least recently used live entry if
  size exceeds `capacity`. Updating an existing key resets its TTL.
- Expiry is exclusive: an entry expires when `expires_at <= now` (so `get` at
  exactly `put_time + ttl_seconds` returns `None`). `get` does not extend TTL.
- `now` values must be non-decreasing; a call with `now` earlier than the
  previous call's `now` raises `ValueError`.

Do not change the class or method signatures. Hidden tests will import `solution.py`.
