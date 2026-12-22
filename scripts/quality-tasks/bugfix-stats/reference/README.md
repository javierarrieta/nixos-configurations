# stats module contract

- `mean(values)` returns the arithmetic mean. Empty input raises `ValueError`.
- `median(values)` returns the median. Even-length input returns the average of
  the two middle values. Empty input raises `ValueError`.
- `mode(values)` returns the most frequent value. Ties are broken by returning
  the smallest tied value. Empty input raises `ValueError`.
