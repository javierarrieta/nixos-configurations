def apply_code(total_cents, code):
    """Apply one discount code to total_cents."""
    if code.startswith("percent:"):
        n = int(code.split(":", 1)[1])
        return total_cents - (total_cents * n // 100)
    if code.startswith("fixed:"):
        c = int(code.split(":", 1)[1])
        return max(0, total_cents - c)
    raise ValueError(f"unknown code: {code!r}")
