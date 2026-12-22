import re

_NAME = re.compile(r"[A-Za-z0-9_-]+")


def _parse(path):
    if not isinstance(path, str) or not path.startswith("$"):
        raise ValueError(f"path must start with '$': {path!r}")
    steps = []
    i = 1
    n = len(path)
    while i < n:
        ch = path[i]
        if ch == ".":
            if i + 1 < n and path[i + 1] == ".":
                i += 2
                m = _NAME.match(path, i)
                if not m:
                    raise ValueError(f"missing name after '..': {path!r}")
                steps.append(("recursive", m.group(0)))
                i = m.end()
            else:
                i += 1
                if i < n and path[i] == "*":
                    steps.append(("wildcard_dict", None))
                    i += 1
                    if i < n and path[i] not in ".[":
                        raise ValueError(f"unexpected char after '.*': {path!r}")
                else:
                    m = _NAME.match(path, i)
                    if not m:
                        raise ValueError(f"missing name after '.': {path!r}")
                    steps.append(("key", m.group(0)))
                    i = m.end()
        elif ch == "[":
            i += 1
            if i >= n:
                raise ValueError(f"unclosed bracket: {path!r}")
            if path[i] in ("'", '"'):
                quote = path[i]
                i += 1
                chars = []
                closed = False
                while i < n:
                    c = path[i]
                    if c == "\\":
                        if i + 1 >= n or path[i + 1] not in ("\\", "'", '"'):
                            raise ValueError(f"invalid escape in key: {path!r}")
                        chars.append(path[i + 1])
                        i += 2
                    elif c == quote:
                        closed = True
                        i += 1
                        break
                    else:
                        chars.append(c)
                        i += 1
                if not closed or i >= n or path[i] != "]":
                    raise ValueError(f"malformed quoted key: {path!r}")
                i += 1
                steps.append(("key", "".join(chars)))
            elif path[i] == "*":
                if i + 1 >= n or path[i + 1] != "]":
                    raise ValueError(f"malformed wildcard: {path!r}")
                i += 2
                steps.append(("wildcard_any", None))
            else:
                j = i
                while j < n and path[j].isdigit():
                    j += 1
                if j == i or j >= n or path[j] != "]":
                    raise ValueError(f"malformed index: {path!r}")
                steps.append(("index", int(path[i:j])))
                i = j + 1
        else:
            raise ValueError(f"unexpected character {ch!r} in path: {path!r}")
    return steps


def _recursive(node, key, out):
    if isinstance(node, dict):
        if key in node:
            out.append(node[key])
        for k in sorted(node):
            _recursive(node[k], key, out)
    elif isinstance(node, list):
        for item in node:
            _recursive(item, key, out)


def query(doc, path):
    steps = _parse(path)
    nodes = [doc]
    for kind, arg in steps:
        out = []
        for node in nodes:
            if kind == "key":
                if isinstance(node, dict) and arg in node:
                    out.append(node[arg])
            elif kind == "index":
                if isinstance(node, list) and 0 <= arg < len(node):
                    out.append(node[arg])
            elif kind == "wildcard_any":
                if isinstance(node, list):
                    out.extend(node)
                elif isinstance(node, dict):
                    out.extend(node[k] for k in sorted(node))
            elif kind == "wildcard_dict":
                if isinstance(node, dict):
                    out.extend(node[k] for k in sorted(node))
            elif kind == "recursive":
                _recursive(node, arg, out)
        nodes = out
    return nodes
