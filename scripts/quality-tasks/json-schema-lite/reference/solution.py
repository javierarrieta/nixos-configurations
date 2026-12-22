import re

_TYPES = {"null", "boolean", "object", "array", "number", "string", "integer"}


def _jeq(a, b):
    if isinstance(a, bool) or isinstance(b, bool):
        return isinstance(a, bool) and isinstance(b, bool) and a == b
    if isinstance(a, (int, float)) and isinstance(b, (int, float)):
        return a == b
    if isinstance(a, list) and isinstance(b, list):
        return len(a) == len(b) and all(_jeq(x, y) for x, y in zip(a, b))
    if isinstance(a, dict) and isinstance(b, dict):
        return set(a) == set(b) and all(_jeq(a[k], b[k]) for k in a)
    if a is None or b is None:
        return a is None and b is None
    if isinstance(a, str) and isinstance(b, str):
        return a == b
    return type(a) is type(b) and a == b


def _is_number(x):
    return isinstance(x, (int, float)) and not isinstance(x, bool)


def _is_type(instance, name):
    if name == "null":
        return instance is None
    if name == "boolean":
        return isinstance(instance, bool)
    if name == "object":
        return isinstance(instance, dict)
    if name == "array":
        return isinstance(instance, list)
    if name == "string":
        return isinstance(instance, str)
    if name == "number":
        return _is_number(instance)
    if name == "integer":
        return isinstance(instance, int) and not isinstance(instance, bool)
    raise ValueError(f"unknown type: {name!r}")


def _require_int(value, keyword, minimum=0):
    if not isinstance(value, int) or isinstance(value, bool) or value < minimum:
        raise ValueError(f"{keyword} must be an integer >= {minimum}")
    return value


def _require_number(value, keyword):
    if not _is_number(value):
        raise ValueError(f"{keyword} must be a number")
    return value


def validate(instance, schema):
    if schema is True:
        return True
    if schema is False:
        return False
    if not isinstance(schema, dict):
        raise ValueError("schema must be a dict or bool")

    if "type" in schema:
        raw = schema["type"]
        types = raw if isinstance(raw, list) else [raw]
        if not types or any(not isinstance(t, str) or t not in _TYPES for t in types):
            raise ValueError(f"invalid type: {raw!r}")
        if not any(_is_type(instance, t) for t in types):
            return False

    if "enum" in schema:
        enum = schema["enum"]
        if not isinstance(enum, list):
            raise ValueError("enum must be a list")
        if not any(_jeq(instance, item) for item in enum):
            return False

    if "const" in schema:
        if not _jeq(instance, schema["const"]):
            return False

    for kw in ("minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum"):
        if kw in schema:
            _require_number(schema[kw], kw)
    if _is_number(instance):
        if "minimum" in schema and instance < schema["minimum"]:
            return False
        if "maximum" in schema and instance > schema["maximum"]:
            return False
        if "exclusiveMinimum" in schema and instance <= schema["exclusiveMinimum"]:
            return False
        if "exclusiveMaximum" in schema and instance >= schema["exclusiveMaximum"]:
            return False

    for kw in ("minLength", "maxLength", "minItems", "maxItems"):
        if kw in schema:
            _require_int(schema[kw], kw, 0)
    pattern = None
    if "pattern" in schema:
        if not isinstance(schema["pattern"], str):
            raise ValueError("pattern must be a string")
        try:
            pattern = re.compile(schema["pattern"])
        except re.error as exc:
            raise ValueError(f"invalid pattern: {exc}") from None
    if isinstance(instance, str):
        if "minLength" in schema and len(instance) < schema["minLength"]:
            return False
        if "maxLength" in schema and len(instance) > schema["maxLength"]:
            return False
        if pattern is not None and pattern.search(instance) is None:
            return False

    if "items" in schema:
        if not isinstance(schema["items"], (dict, bool)):
            raise ValueError("items must be a schema")
    if "uniqueItems" in schema:
        if not isinstance(schema["uniqueItems"], bool):
            raise ValueError("uniqueItems must be a boolean")
    if isinstance(instance, list):
        if "minItems" in schema and len(instance) < schema["minItems"]:
            return False
        if "maxItems" in schema and len(instance) > schema["maxItems"]:
            return False
        if "items" in schema:
            if not all(validate(item, schema["items"]) for item in instance):
                return False
        if schema.get("uniqueItems"):
            for i in range(len(instance)):
                for j in range(i + 1, len(instance)):
                    if _jeq(instance[i], instance[j]):
                        return False

    if "required" in schema:
        req = schema["required"]
        if not isinstance(req, list) or any(not isinstance(k, str) for k in req):
            raise ValueError("required must be a list of strings")
    if "properties" in schema:
        if not isinstance(schema["properties"], dict):
            raise ValueError("properties must be a dict")
    extra = schema.get("additionalProperties", True)
    if not isinstance(extra, (dict, bool)):
        raise ValueError("additionalProperties must be a boolean or schema")
    if isinstance(instance, dict):
        if "required" in schema:
            if any(key not in instance for key in schema["required"]):
                return False
        props = schema.get("properties", {})
        for key, subschema in props.items():
            if key in instance and not validate(instance[key], subschema):
                return False
        if extra is False:
            if any(key not in props for key in instance):
                return False
        elif isinstance(extra, dict):
            for key, value in instance.items():
                if key not in props and not validate(value, extra):
                    return False

    if "allOf" in schema:
        subs = schema["allOf"]
        if not isinstance(subs, list) or any(not isinstance(s, (dict, bool)) for s in subs):
            raise ValueError("allOf must be a list of schemas")
        if not all(validate(instance, s) for s in subs):
            return False
    if "anyOf" in schema:
        subs = schema["anyOf"]
        if not isinstance(subs, list) or any(not isinstance(s, (dict, bool)) for s in subs):
            raise ValueError("anyOf must be a list of schemas")
        if not any(validate(instance, s) for s in subs):
            return False
    if "oneOf" in schema:
        subs = schema["oneOf"]
        if not isinstance(subs, list) or any(not isinstance(s, (dict, bool)) for s in subs):
            raise ValueError("oneOf must be a list of schemas")
        if sum(1 for s in subs if validate(instance, s)) != 1:
            return False
    if "not" in schema:
        if not isinstance(schema["not"], (dict, bool)):
            raise ValueError("not must be a schema")
        if validate(instance, schema["not"]):
            return False

    return True
