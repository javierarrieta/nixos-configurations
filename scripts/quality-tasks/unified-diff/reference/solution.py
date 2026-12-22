import re

_HEADER = re.compile(r"^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?:.*)$")


def _parse_hunks(patch):
    hunks = []
    lines = patch.splitlines()
    i = 0
    while i < len(lines):
        line = lines[i]
        if not line.startswith("@@"):
            i += 1
            continue
        m = _HEADER.match(line)
        if not m:
            raise ValueError(f"malformed hunk header: {line!r}")
        old_start = int(m.group(1))
        old_count = int(m.group(2)) if m.group(2) is not None else 1
        new_start = int(m.group(3))
        new_count = int(m.group(4)) if m.group(4) is not None else 1
        i += 1
        body = []
        while i < len(lines) and not lines[i].startswith("@@"):
            body.append(lines[i])
            i += 1
        old_lines = []
        new_lines = []
        seen_old = 0
        seen_new = 0
        for raw in body:
            if raw == "":
                raise ValueError("empty hunk body line")
            prefix, text = raw[0], raw[1:]
            if prefix == " ":
                old_lines.append(text)
                new_lines.append(text)
                seen_old += 1
                seen_new += 1
            elif prefix == "-":
                old_lines.append(text)
                seen_old += 1
            elif prefix == "+":
                new_lines.append(text)
                seen_new += 1
            else:
                raise ValueError(f"invalid hunk line prefix: {raw!r}")
        if seen_old != old_count or seen_new != new_count:
            raise ValueError("hunk line counts do not match header")
        hunks.append((old_start, old_count, new_start, new_count, old_lines, new_lines))
    return hunks


def apply_unified_diff(original, patch):
    input_lines = original.splitlines()
    trailing = original.endswith("\n") and len(input_lines) > 0
    result = list(input_lines)
    offset = 0
    for old_start, old_count, new_start, new_count, old_lines, new_lines in _parse_hunks(patch):
        if old_count > 0:
            if old_start < 1:
                raise ValueError("old_start must be >= 1 when old_count > 0")
            index = old_start - 1 + offset
        else:
            index = old_start + offset
        if index < 0 or index + old_count > len(result):
            raise ValueError("hunk out of range")
        if result[index:index + old_count] != old_lines:
            raise ValueError("context mismatch")
        result[index:index + old_count] = new_lines
        offset += new_count - old_count
    if not result:
        return ""
    out = "\n".join(result)
    if trailing:
        out += "\n"
    return out
