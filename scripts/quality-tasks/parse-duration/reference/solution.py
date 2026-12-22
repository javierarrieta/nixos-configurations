import re

_UNITS = {"d": 86400, "h": 3600, "m": 60, "s": 1}


def parse_duration(text):
    """Parse a duration like '1h30m' into integer seconds, or raise ValueError."""
    if not isinstance(text, str):
        raise ValueError("duration must be a string")
    s = text.strip()
    if not s:
        raise ValueError("empty duration")
    total = 0
    pos = 0
    while pos < len(s):
        m = re.match(r"(\d+)([a-z])", s[pos:])
        if not m:
            raise ValueError(f"invalid duration: {text!r}")
        value, unit = int(m.group(1)), m.group(2)
        if unit not in _UNITS:
            raise ValueError(f"unknown unit {unit!r} in {text!r}")
        total += value * _UNITS[unit]
        pos += m.end()
    return total
