Implement `SlidingWindowLimiter` in `solution.py`.

Required API:

- `SlidingWindowLimiter(limit, window_seconds)`: raise `ValueError` if
  `limit <= 0` or `window_seconds <= 0`.
- `allow(now)`: `now` is a monotonically non-decreasing float timestamp in
  seconds. Raise `ValueError` if `now` is earlier than the previous call's `now`.
- A request is allowed if the number of previously allowed timestamps strictly
  greater than `now - window_seconds` is less than `limit`. When allowed, record
  `now` and return `True`; when denied, return `False` and do not record it.
  (A timestamp exactly `window_seconds` old has expired; the window is
  `(now - window_seconds, now]`.)

Do not change the class or method signatures. Hidden tests will import `solution.py`.
