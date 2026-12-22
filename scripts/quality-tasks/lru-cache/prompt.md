Implement `LRUCache` in `solution.py`.

Required API:

- `LRUCache(capacity)`: if `capacity <= 0`, the cache stores nothing (`get`
  always returns `None`, `put` is a no-op).
- `get(key)`: return the stored value, or `None` if absent. A hit marks the key
  as most recently used.
- `put(key, value)`: insert or update the key and mark it most recently used.
  If the cache exceeds `capacity`, evict the least recently used key.

Do not change the class or method signatures. Hidden tests will import `solution.py`.
