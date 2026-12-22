Implement `validate(instance, schema)` in `solution.py`, a validator for a
useful subset of JSON Schema, returning `bool`.

Supported keywords (unknown keywords are ignored):
- boolean schema: `True` accepts everything, `False` accepts nothing.
- `type`: one of `"null"`, `"boolean"`, `"object"`, `"array"`, `"number"`,
  `"string"`, `"integer"`, or a non-empty list of those. "integer" means a Python `int`
  that is not `bool`; "number" means `int`/`float` (not `bool`).
- `enum` (list) and `const`: JSON equality — booleans equal only booleans,
  numbers/ints compare numerically, arrays and objects compare element-wise.
- Numeric: `minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum`
  (applied only when the instance is a number).
- String: `minLength`, `maxLength` (Unicode code points) and `pattern`
  (Python regex `re.search` semantics), applied only to strings.
- Array: `items` (a schema applied to every element), `minItems`, `maxItems`,
  `uniqueItems` (boolean; uniqueness by JSON equality), applied to arrays.
- Object: `required` (list of strings), `properties` (map name -> schema),
  `additionalProperties` (boolean, or a schema applied to keys not listed in
  `properties`), applied to objects.
- `allOf` (list), `anyOf` (list), `oneOf` (list; exactly one must match),
  `not` (schema).
- Keywords only constrain instances of their applicable type; e.g. `minLength`
  never rejects a number.

Raise `ValueError` for a malformed schema: non-dict/non-bool schema, unknown
`type` name, `enum` not a list, non-integer or negative length/count limits,
non-numeric numeric limits, `required` not a list of strings, `properties` not
a dict, invalid regex pattern, or malformed combinators (`allOf`/`anyOf`/
`oneOf` not a list, `not` not a schema).

Do not change the function signature. Hidden tests will import `solution.py`.
