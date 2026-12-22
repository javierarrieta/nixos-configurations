Implement `query(doc, path)` in `solution.py`, a small JSONPath-like query
engine returning a list of matched values.

`path` must start with `$` and is a sequence of steps:
- `$` alone returns `[doc]`.
- `.name` selects the key `name` (name chars `[A-Za-z0-9_-]+`).
- `['key']` or `["key"]` selects a dict key with arbitrary characters;
  backslash escapes `\\`, `\'` and `\"` are decoded, any other escape or an
  unterminated quote raises `ValueError`.
- `[i]` selects the non-negative integer index `i` of a list.
- `[*]` selects all list elements in order, or all dict values (dict keys
  visited in sorted order).
- `.*` selects all dict values (keys visited in sorted order); it selects
  nothing on a list.
- `..name` recursively descends: for each node, if it is a dict containing
  `name`, add that value first, then recurse into all children (dict keys in
  sorted order, list elements in order).

Matching rules:
- A step that does not apply to a node's type (e.g. `.key` on a list, `[i]` on
  a dict) contributes nothing. Missing keys and out-of-range indices contribute
  nothing. The result preserves match order and may contain duplicates.
- Invalid path syntax (not starting with `$`, empty/unclosed brackets, empty
  `.` name, negative or non-numeric index, empty brackets, trailing garbage)
  raises `ValueError` even when the document is empty.

Do not change the function signature. Hidden tests will import `solution.py`.
