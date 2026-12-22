import re

_IDENT = re.compile(r"^[0-9A-Za-z-]+$")


def _parse(version):
    if not isinstance(version, str) or not version:
        raise ValueError(f"invalid version: {version!r}")
    if version.count("+") > 1:
        raise ValueError(f"invalid version: {version!r}")
    core_and_pre, sep, build = version.partition("+")
    if sep:
        if not build:
            raise ValueError(f"empty build metadata: {version!r}")
        for ident in build.split("."):
            if not _IDENT.match(ident):
                raise ValueError(f"invalid build metadata: {version!r}")
    core, dash, pre = core_and_pre.partition("-")
    parts = core.split(".")
    if len(parts) != 3 or not all(p.isdigit() for p in parts):
        raise ValueError(f"invalid version: {version!r}")
    prerelease = []
    if dash:
        if not pre:
            raise ValueError(f"empty prerelease: {version!r}")
        prerelease = pre.split(".")
        for ident in prerelease:
            if not _IDENT.match(ident):
                raise ValueError(f"invalid prerelease: {version!r}")
    return tuple(int(p) for p in parts), prerelease


def _cmp_prerelease(a, b):
    for x, y in zip(a, b):
        if x == y:
            continue
        x_num, y_num = x.isdigit(), y.isdigit()
        if x_num and y_num:
            return -1 if int(x) < int(y) else 1
        if x_num != y_num:
            return -1 if x_num else 1
        return -1 if x < y else 1
    if len(a) == len(b):
        return 0
    return -1 if len(a) < len(b) else 1


def compare_versions(a, b):
    """Compare two semantic version strings: -1, 0 or 1. Raises ValueError if malformed."""
    core_a, pre_a = _parse(a)
    core_b, pre_b = _parse(b)
    if core_a != core_b:
        return -1 if core_a < core_b else 1
    if not pre_a and not pre_b:
        return 0
    if not pre_a:
        return 1
    if not pre_b:
        return -1
    return _cmp_prerelease(pre_a, pre_b)
