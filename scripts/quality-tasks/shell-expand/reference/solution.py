import re

_NAME = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")


def expand_args(line, env):
    if not isinstance(line, str):
        raise ValueError("line must be a string")
    if env is None:
        env = {}
    args = []
    cur = []
    in_word = False
    i = 0
    n = len(line)

    def expand_var(pos):
        if pos < n and line[pos] == "{":
            end = line.find("}", pos + 1)
            if end == -1:
                raise ValueError("unterminated ${...}")
            name = line[pos + 1:end]
            if not _NAME.fullmatch(name):
                raise ValueError(f"invalid variable name: {name!r}")
            return str(env.get(name, "")), end + 1
        m = _NAME.match(line, pos)
        if m:
            return str(env.get(m.group(0), "")), m.end()
        return "$", pos

    while i < n:
        c = line[i]
        if c.isspace():
            if in_word:
                args.append("".join(cur))
                cur = []
                in_word = False
            i += 1
        elif c == "'":
            in_word = True
            i += 1
            closed = False
            while i < n:
                if line[i] == "'":
                    closed = True
                    i += 1
                    break
                cur.append(line[i])
                i += 1
            if not closed:
                raise ValueError("unterminated single quote")
        elif c == '"':
            in_word = True
            i += 1
            closed = False
            while i < n:
                ch = line[i]
                if ch == '"':
                    closed = True
                    i += 1
                    break
                if ch == "\\":
                    if i + 1 >= n:
                        raise ValueError("trailing backslash")
                    nxt = line[i + 1]
                    if nxt in ('"', "\\", "$"):
                        cur.append(nxt)
                    else:
                        cur.append("\\")
                        cur.append(nxt)
                    i += 2
                elif ch == "$":
                    val, i = expand_var(i + 1)
                    cur.append(val)
                else:
                    cur.append(ch)
                    i += 1
            if not closed:
                raise ValueError("unterminated double quote")
        elif c == "\\":
            if i + 1 >= n:
                raise ValueError("trailing backslash")
            in_word = True
            cur.append(line[i + 1])
            i += 2
        elif c == "$":
            in_word = True
            val, i = expand_var(i + 1)
            cur.append(val)
        else:
            in_word = True
            cur.append(c)
            i += 1
    if in_word:
        args.append("".join(cur))
    return args
