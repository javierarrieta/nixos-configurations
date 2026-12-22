Implement `apply_unified_diff(original, patch)` in `solution.py`.

Apply a unified diff (as produced by `diff -u`) to the text `original` and
return the patched text.

Format rules:
- Split `original` into lines with `str.splitlines()` (line terminators are
  not part of the lines). Preserve the original trailing-newline convention:
  if the original is non-empty and ends with `\n`, the result ends with `\n`
  when it has lines; otherwise it does not.
- The patch contains zero or more hunks. Lines before the first hunk header
  (e.g. `---`, `+++`, `diff`, `index`) are ignored. A hunk header matches
  `@@ -old_start[,old_count] +new_start[,new_count] @@` optionally followed by
  text; omitted counts default to 1.
- Hunk body lines start with `' '` (context), `'-'` (delete) or `'+'` (add).
  Any other body line raises `ValueError`. The number of context+delete lines
  must equal `old_count`, and context+add lines must equal `new_count`.
- Hunks apply in order. The expected position in the current result is computed
  from the original line numbers plus the accumulated offset from earlier
  hunks: when `old_count > 0` the base index is `old_start - 1`; when
  `old_count == 0` it is `old_start` (so `-0,0` inserts at the very beginning).
  The context/deleted lines must match the current result exactly at that
  position, otherwise raise `ValueError`, as does any out-of-range position or
  malformed hunk header.
- A patch with no hunks returns the original text unchanged.

Do not change the function signature. Hidden tests will import `solution.py`.
