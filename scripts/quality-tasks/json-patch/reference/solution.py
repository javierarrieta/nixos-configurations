import copy


def _parse_pointer(pointer):
    if not isinstance(pointer, str):
        raise ValueError("path must be a string")
    if pointer == "":
        return []
    if not pointer.startswith("/"):
        raise ValueError(f"invalid pointer: {pointer!r}")
    tokens = []
    for raw in pointer[1:].split("/"):
        out = []
        i = 0
        while i < len(raw):
            ch = raw[i]
            if ch == "~":
                if i + 1 >= len(raw) or raw[i + 1] not in ("0", "1"):
                    raise ValueError(f"invalid pointer escape: {pointer!r}")
                out.append("~" if raw[i + 1] == "0" else "/")
                i += 2
            else:
                out.append(ch)
                i += 1
        tokens.append("".join(out))
    return tokens


def _index(container_len, token):
    if not token or token == "-" or (len(token) > 1 and token[0] == "0") or not token.isdigit():
        raise ValueError(f"invalid list index: {token!r}")
    return int(token)


def _get(doc, tokens):
    cur = doc
    for tok in tokens:
        if isinstance(cur, dict):
            if tok not in cur:
                raise ValueError(f"missing key: {tok!r}")
            cur = cur[tok]
        elif isinstance(cur, list):
            idx = _index(len(cur), tok)
            if idx >= len(cur):
                raise ValueError(f"index out of range: {tok!r}")
            cur = cur[idx]
        else:
            raise ValueError("cannot traverse scalar")
    return cur


def _parent(doc, tokens):
    if not tokens:
        raise ValueError("empty path has no parent")
    parent = _get(doc, tokens[:-1])
    return parent, tokens[-1]


def _add(doc, tokens, value):
    if not tokens:
        return copy.deepcopy(value)
    parent, key = _parent(doc, tokens)
    val = copy.deepcopy(value)
    if isinstance(parent, dict):
        parent[key] = val
    elif isinstance(parent, list):
        if key == "-":
            parent.append(val)
        else:
            idx = _index(len(parent), key)
            if idx > len(parent):
                raise ValueError(f"index out of range: {key!r}")
            parent.insert(idx, val)
    else:
        raise ValueError("cannot add to scalar")
    return doc


def _remove(doc, tokens):
    if not tokens:
        raise ValueError("cannot remove root")
    parent, key = _parent(doc, tokens)
    if isinstance(parent, dict):
        if key not in parent:
            raise ValueError(f"missing key: {key!r}")
        del parent[key]
    elif isinstance(parent, list):
        idx = _index(len(parent), key)
        if idx >= len(parent):
            raise ValueError(f"index out of range: {key!r}")
        parent.pop(idx)
    else:
        raise ValueError("cannot remove from scalar")
    return doc


def _replace(doc, tokens, value):
    if not tokens:
        return copy.deepcopy(value)
    parent, key = _parent(doc, tokens)
    val = copy.deepcopy(value)
    if isinstance(parent, dict):
        if key not in parent:
            raise ValueError(f"missing key: {key!r}")
        parent[key] = val
    elif isinstance(parent, list):
        idx = _index(len(parent), key)
        if idx >= len(parent):
            raise ValueError(f"index out of range: {key!r}")
        parent[idx] = val
    else:
        raise ValueError("cannot replace in scalar")
    return doc


def apply_patch(doc, operations):
    result = copy.deepcopy(doc)
    if not isinstance(operations, list):
        raise ValueError("operations must be a list")
    for op in operations:
        if not isinstance(op, dict):
            raise ValueError("operation must be a dict")
        name = op.get("op")
        if "path" not in op:
            raise ValueError("missing path")
        path = _parse_pointer(op["path"])
        if name == "add":
            if "value" not in op:
                raise ValueError("missing value")
            result = _add(result, path, op["value"])
        elif name == "remove":
            result = _remove(result, path)
        elif name == "replace":
            if "value" not in op:
                raise ValueError("missing value")
            result = _replace(result, path, op["value"])
        elif name == "test":
            if "value" not in op:
                raise ValueError("missing value")
            if _get(result, path) != op["value"]:
                raise ValueError("test failed")
        elif name in ("move", "copy"):
            if "from" not in op:
                raise ValueError("missing from")
            src = _parse_pointer(op["from"])
            if not src:
                raise ValueError("from cannot be root")
            value = _get(result, src)
            if name == "move":
                if op["path"] == op["from"]:
                    continue
                if op["path"].startswith(op["from"] + "/"):
                    raise ValueError("cannot move into descendant")
                result = _remove(result, src)
            result = _add(result, path, value)
        else:
            raise ValueError(f"unknown op: {name!r}")
    return result
