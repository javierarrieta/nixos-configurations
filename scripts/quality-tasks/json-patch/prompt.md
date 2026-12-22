Implement `apply_patch(doc, operations)` in `solution.py`, an immutable subset
of RFC 6902 JSON Patch with RFC 6901 JSON Pointers.

- `doc` is a JSON-like value (dict, list, str, int, float, bool, None).
- `operations` is a list of operation dicts. Each has `"op"` and `"path"`;
  `add`/`replace`/`test` also have `"value"`; `move`/`copy` have `"from"`.
- Supported ops: `add`, `remove`, `replace`, `move`, `copy`, `test`.
- Return the new document. Do not mutate `doc` or `operations`.

Pointer and operation rules:
- Path is `""` (the whole document) or begins with `/`; otherwise raise
  `ValueError`. Tokens are separated by `/`; `~1` decodes to `/` and `~0` to
  `~`; any other `~` sequence is invalid and raises `ValueError`.
- Traversing a dict requires the key to exist. Traversing a list requires a
  decimal index without leading zeros (except `"0"`), or `"-"` only as the final
  token of `add` (append).
- `add`: dict key is set (replacing if present); list inserts at index `0..len`
  (`"-"` = append); path `""` replaces the document. Parent must exist.
- `remove`: target must exist; path `""` raises `ValueError`.
- `replace`: target must exist (dict key present or valid list index); path `""`
  replaces the document.
- `move`: remove `from` then add at `path`; `from` must exist; moving a path
  into its own descendant raises `ValueError`; `from == ""` raises `ValueError`.
- `copy`: deeply copy the value at `from` and add it at `path`.
- `test`: raise `ValueError` if the value at `path` is missing or not equal to
  `"value"`; otherwise continue.
- Any unknown op, missing member, missing target, or out-of-range list index
  raises `ValueError`. Operations are applied sequentially to the returned
  document.

Do not change the function signature. Hidden tests will import `solution.py`.
