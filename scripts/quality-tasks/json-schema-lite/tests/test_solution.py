import unittest

from solution import validate


class TestJsonSchemaLite(unittest.TestCase):
    def test_boolean_schemas_and_types(self):
        self.assertTrue(validate(1, True))
        self.assertFalse(validate(1, False))
        self.assertTrue(validate(None, {"type": "null"}))
        self.assertTrue(validate(True, {"type": "boolean"}))
        self.assertFalse(validate(1, {"type": "boolean"}))
        self.assertTrue(validate(3, {"type": "integer"}))
        self.assertFalse(validate(True, {"type": "integer"}))
        self.assertFalse(validate(3.0, {"type": "integer"}))
        self.assertTrue(validate(3.5, {"type": "number"}))
        self.assertTrue(validate(3, {"type": ["string", "integer"]}))
        self.assertFalse(validate(3.5, {"type": ["string", "integer"]}))

    def test_enum_const_and_json_equality(self):
        self.assertTrue(validate(1, {"enum": [True, 1]}))
        self.assertFalse(validate(True, {"const": 1}))
        self.assertTrue(validate(True, {"const": True}))
        self.assertTrue(validate({"a": [1, 2]}, {"const": {"a": [1, 2]}}))
        self.assertFalse(validate({"a": [1, 2]}, {"const": {"a": [1, 3]}}))

    def test_numeric_and_string_keywords(self):
        self.assertTrue(validate(5, {"minimum": 5, "maximum": 10}))
        self.assertFalse(validate(4, {"minimum": 5}))
        self.assertFalse(validate(5, {"exclusiveMinimum": 5}))
        self.assertTrue(validate(10, {"maximum": 10}))
        self.assertFalse(validate(10, {"exclusiveMaximum": 10}))
        self.assertTrue(validate("abc", {"minLength": 2, "maxLength": 3}))
        self.assertFalse(validate("a", {"minLength": 2}))
        self.assertFalse(validate("abcd", {"maxLength": 3}))
        self.assertTrue(validate("hello", {"pattern": "ell"}))
        self.assertFalse(validate("hello", {"pattern": "^ell"}))
        self.assertTrue(validate(5, {"minLength": 100}))  # not a string -> ignored

    def test_arrays(self):
        schema = {"items": {"type": "integer"}, "minItems": 1, "maxItems": 3, "uniqueItems": True}
        self.assertTrue(validate([1, 2, 3], schema))
        self.assertFalse(validate([], schema))
        self.assertFalse(validate([1, 2, 3, 4], schema))
        self.assertFalse(validate([1, 2, 2], schema))
        self.assertFalse(validate([True, 1], schema))
        self.assertFalse(validate(["a"], schema))
        # True and 1 are distinct by JSON equality, so [True, 1] is unique
        self.assertTrue(validate([True, 1], {"uniqueItems": True}))

    def test_objects(self):
        schema = {
            "type": "object",
            "required": ["name"],
            "properties": {
                "name": {"type": "string", "minLength": 1},
                "age": {"type": "integer", "minimum": 0},
            },
            "additionalProperties": False,
        }
        self.assertTrue(validate({"name": "a", "age": 3}, schema))
        self.assertFalse(validate({"age": 3}, schema))
        self.assertFalse(validate({"name": "", "age": 3}, schema))
        self.assertFalse(validate({"name": "a", "extra": 1}, schema))
        self.assertTrue(validate({"name": "a", "extra": 1}, {**schema, "additionalProperties": True}))
        extra_schema = {**schema, "additionalProperties": {"type": "integer"}}
        self.assertTrue(validate({"name": "a", "extra": 1}, extra_schema))
        self.assertFalse(validate({"name": "a", "extra": "x"}, extra_schema))
        self.assertTrue(validate({"other": 1}, {"properties": {"x": {"type": "string"}}}))

    def test_combinators_and_nesting(self):
        schema = {
            "type": "object",
            "properties": {"v": {"oneOf": [{"type": "integer", "minimum": 10}, {"type": "string"}]}},
            "allOf": [{"required": ["v"]}, {"not": {"properties": {"v": {"const": 10}}}}],
        }
        self.assertTrue(validate({"v": 11}, schema))
        self.assertTrue(validate({"v": "x"}, schema))
        self.assertFalse(validate({"v": 10}, schema))
        self.assertFalse(validate({"v": 5}, schema))
        self.assertTrue(validate(3, {"anyOf": [{"type": "string"}, {"type": "integer"}]}))
        self.assertFalse(validate(3, {"anyOf": [{"type": "string"}, {"type": "null"}]}))

    def test_invalid_schemas(self):
        bad = [
            "not a schema", 5, {"type": "bogus"}, {"type": []},
            {"enum": 3}, {"minLength": -1}, {"maxItems": 1.5},
            {"minimum": "5"}, {"required": "name"}, {"required": [1]},
            {"properties": []}, {"pattern": "["}, {"allOf": {}},
            {"anyOf": "x"}, {"oneOf": [1]}, {"not": "x"}, {"items": 3},
            {"uniqueItems": "yes"}, {"additionalProperties": 1},
        ]
        for schema in bad:
            with self.subTest(schema=schema):
                with self.assertRaises(ValueError):
                    validate(1, schema)


if __name__ == "__main__":
    unittest.main()
