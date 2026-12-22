from datetime import datetime

_MONTHS = {
    "jan": 1, "feb": 2, "mar": 3, "apr": 4, "may": 5, "jun": 6,
    "jul": 7, "aug": 8, "sep": 9, "oct": 10, "nov": 11, "dec": 12,
}
_DOWS = {
    "sun": 0, "mon": 1, "tue": 2, "wed": 3, "thu": 4, "fri": 5, "sat": 6,
}


def _parse_atom(token, lo, hi, names):
    if not token:
        raise ValueError("empty value")

    def one(tok):
        low = tok.lower()
        if names and low in names:
            value = names[low]
        elif tok.isdigit():
            value = int(tok)
        else:
            raise ValueError(f"invalid value: {tok!r}")
        if value < lo or value > hi:
            raise ValueError(f"value out of range: {tok!r}")
        return value

    return one(token)


def _parse_field(expr, lo, hi, names=None):
    if not expr:
        raise ValueError("empty field")
    values = set()
    for part in expr.split(","):
        if not part:
            raise ValueError("empty list item")
        if part == "*":
            values.update(range(lo, hi + 1))
            continue
        if "/" in part:
            base, _, step_s = part.partition("/")
            if "/" in step_s or not step_s.isdigit():
                raise ValueError(f"invalid step: {part!r}")
            step = int(step_s)
            if step <= 0:
                raise ValueError(f"step must be positive: {part!r}")
            if base == "*":
                start, end = lo, hi
            elif "-" in base:
                a_s, _, b_s = base.partition("-")
                if "-" in b_s:
                    raise ValueError(f"invalid range: {base!r}")
                start = _parse_atom(a_s, lo, hi, names)
                end = _parse_atom(b_s, lo, hi, names)
                if start > end:
                    raise ValueError(f"range start > end: {base!r}")
            else:
                raise ValueError(f"step requires '*' or a range: {part!r}")
            values.update(range(start, end + 1, step))
        elif "-" in part:
            a_s, _, b_s = part.partition("-")
            if "-" in b_s:
                raise ValueError(f"invalid range: {part!r}")
            start = _parse_atom(a_s, lo, hi, names)
            end = _parse_atom(b_s, lo, hi, names)
            if start > end:
                raise ValueError(f"range start > end: {part!r}")
            values.update(range(start, end + 1))
        else:
            values.add(_parse_atom(part, lo, hi, names))
    return values, expr != "*"


def cron_matches(expr, dt):
    if not isinstance(expr, str):
        raise ValueError("expression must be a string")
    if not isinstance(dt, datetime):
        raise ValueError("dt must be a datetime")
    fields = expr.split()
    if len(fields) != 5:
        raise ValueError("cron expression must have exactly 5 fields")
    minute_set, _ = _parse_field(fields[0], 0, 59)
    hour_set, _ = _parse_field(fields[1], 0, 23)
    dom_set, dom_restricted = _parse_field(fields[2], 1, 31)
    month_set, _ = _parse_field(fields[3], 1, 12, _MONTHS)
    dow_set, dow_restricted = _parse_field(fields[4], 0, 6, _DOWS)
    if dt.minute not in minute_set or dt.hour not in hour_set or dt.month not in month_set:
        return False
    dom_ok = dt.day in dom_set
    dow = (dt.weekday() + 1) % 7
    dow_ok = dow in dow_set
    if dom_restricted and dow_restricted:
        return dom_ok or dow_ok
    return dom_ok and dow_ok
