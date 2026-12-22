from functools import lru_cache

_ESCAPABLE = set("\\.*+?^$")


def _parse(pattern):
    if not isinstance(pattern, str):
        raise ValueError("pattern must be a string")
    start_anchor = False
    end_anchor = False
    atoms = []
    i = 0
    n = len(pattern)
    while i < n:
        ch = pattern[i]
        if ch == "\\":
            if i + 1 >= n:
                raise ValueError("trailing backslash")
            nxt = pattern[i + 1]
            if nxt not in _ESCAPABLE:
                raise ValueError(f"unknown escape: \\{nxt}")
            atom = ("lit", nxt)
            i += 2
        elif ch == "^":
            if i != 0:
                raise ValueError("^ must be at pattern start")
            start_anchor = True
            i += 1
            continue
        elif ch == "$":
            if i != n - 1:
                raise ValueError("$ must be at pattern end")
            end_anchor = True
            i += 1
            continue
        elif ch in "*+?":
            raise ValueError("quantifier without atom")
        elif ch == ".":
            atom = ("any", None)
            i += 1
        else:
            atom = ("lit", ch)
            i += 1
        quantifier = None
        if i < n and pattern[i] in "*+?":
            quantifier = pattern[i]
            i += 1
            if i < n and pattern[i] in "*+?":
                raise ValueError("consecutive quantifiers")
        atoms.append((atom, quantifier))
    return atoms, start_anchor, end_anchor


def matches(pattern, text):
    if not isinstance(text, str):
        raise ValueError("text must be a string")
    atoms, start_anchor, end_anchor = _parse(pattern)
    n_text = len(text)

    def atom_matches(atom, pos):
        if pos >= n_text:
            return False
        kind, value = atom
        return kind == "any" or text[pos] == value

    @lru_cache(maxsize=None)
    def go(ai, pos):
        if ai == len(atoms):
            return (not end_anchor) or pos == n_text
        atom, quantifier = atoms[ai]
        if quantifier is None:
            return atom_matches(atom, pos) and go(ai + 1, pos + 1)
        if quantifier == "?":
            return go(ai + 1, pos) or (atom_matches(atom, pos) and go(ai + 1, pos + 1))
        if quantifier == "*":
            return go(ai + 1, pos) or (atom_matches(atom, pos) and go(ai, pos + 1))
        # '+'
        return atom_matches(atom, pos) and (go(ai + 1, pos + 1) or go(ai, pos + 1))

    starts = [0] if start_anchor else range(n_text + 1)
    return any(go(0, start) for start in starts)
