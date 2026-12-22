def _parse_int(raw):
    if not raw or not raw.isdigit():
        raise ValueError(f"invalid integer: {raw!r}")
    return int(raw)


def apply_code(total_cents, code):
    """Apply one discount code to total_cents."""
    if not isinstance(total_cents, int) or isinstance(total_cents, bool) or total_cents < 0:
        raise ValueError("total_cents must be a non-negative integer")
    if not isinstance(code, str) or ":" not in code:
        raise ValueError(f"invalid code: {code!r}")
    kind, raw = code.split(":", 1)
    value = _parse_int(raw)
    if kind == "percent":
        if value > 100:
            raise ValueError(f"percent out of range: {value}")
        discount = (total_cents * value + 50) // 100
        return total_cents - discount
    if kind == "fixed":
        return max(0, total_cents - value)
    raise ValueError(f"unknown code: {code!r}")
