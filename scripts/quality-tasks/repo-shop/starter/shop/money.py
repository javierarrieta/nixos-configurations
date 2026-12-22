def parse_cents(text):
    """Parse a price string into integer cents."""
    value = float(text)
    if value < 0:
        raise ValueError("negative price")
    return int(value * 100)
