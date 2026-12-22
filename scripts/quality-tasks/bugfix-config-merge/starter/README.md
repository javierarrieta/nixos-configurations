# deep_merge contract

`deep_merge(base, override)` returns a new dict combining two mappings:

- The inputs must not be mutated.
- For a key present in both where both values are dicts, merge them recursively.
- Otherwise the `override` value replaces the `base` value (lists are replaced,
  not concatenated; `None` replaces a dict or scalar).
- Keys only in `base` are kept; keys only in `override` are added.
- The result must not share nested mutable containers with `base` or `override`.
