def _parse_value(raw):
    value = raw.strip()
    if not value.startswith('"'):
        return value
    out = []
    i = 1
    closed = False
    escapes = {"\\": "\\", '"': '"', "n": "\n", "t": "\t"}
    while i < len(value):
        ch = value[i]
        if ch == "\\":
            if i + 1 >= len(value) or value[i + 1] not in escapes:
                raise ValueError("invalid escape in quoted value")
            out.append(escapes[value[i + 1]])
            i += 2
        elif ch == '"':
            closed = True
            i += 1
            break
        else:
            out.append(ch)
            i += 1
    if not closed or value[i:].strip():
        raise ValueError("malformed quoted value")
    return "".join(out)


def parse_ini(text):
    if not isinstance(text, str):
        raise ValueError("input must be a string")
    result = {}
    current = None
    for lineno, raw in enumerate(text.splitlines(), start=1):
        line = raw.strip()
        if not line or line[0] in "#;":
            continue
        if line.startswith("["):
            if not line.endswith("]"):
                raise ValueError(f"line {lineno}: malformed section header")
            name = line[1:-1].strip()
            if not name or "[" in name or "]" in name:
                raise ValueError(f"line {lineno}: invalid section name")
            current = result.setdefault(name, {})
            continue
        if "=" not in line:
            raise ValueError(f"line {lineno}: expected key=value")
        key, _, raw_value = line.partition("=")
        key = key.strip()
        if not key:
            raise ValueError(f"line {lineno}: empty key")
        if current is None:
            raise ValueError(f"line {lineno}: key outside any section")
        if key in current:
            raise ValueError(f"line {lineno}: duplicate key {key!r}")
        current[key] = _parse_value(raw_value)
    return result
