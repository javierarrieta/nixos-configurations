import re


def parse_cents(text):
    """Parse a price string into integer cents."""
    if not isinstance(text, str):
        raise ValueError("price must be a string")
    s = text.strip()
    if not re.fullmatch(r"\d+(?:\.\d{1,2})?", s):
        raise ValueError(f"invalid price: {text!r}")
    whole, _, frac = s.partition(".")
    return int(whole) * 100 + int((frac + "00")[:2])
