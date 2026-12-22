import unittest

from solution import query


class TestJsonPathLite(unittest.TestCase):
    def test_root_and_simple_paths(self):
        doc = {"a": {"b": [10, 20, 30]}, "x": {"a": 1}}
        self.assertEqual(query(doc, "$"), [doc])
        self.assertEqual(query(doc, "$.a.b[1]"), [20])
        self.assertEqual(query(doc, "$.missing"), [])
        self.assertEqual(query(doc, "$.a.b.nope"), [])
        self.assertEqual(query(doc, "$.a[0]"), [])
        self.assertEqual(query([1, 2], "$.a"), [])

    def test_wildcards(self):
        doc = {
            "items": [{"name": "a"}, {"name": "b"}],
            "objs": {"b": {"v": 2}, "a": {"v": 1}},
            "arr": [3, 1, 2],
        }
        self.assertEqual(query(doc, "$.items[*].name"), ["a", "b"])
        self.assertEqual(query(doc, "$.objs.*.v"), [1, 2])
        self.assertEqual(query(doc, "$.objs[*].v"), [1, 2])
        self.assertEqual(query(doc, "$.arr[*]"), [3, 1, 2])
        self.assertEqual(query(doc, "$.arr.*"), [])
        self.assertEqual(query(doc, "$.objs.*"), [{"v": 1}, {"v": 2}])

    def test_quoted_keys_and_escapes(self):
        doc = {"a.b": 1, "x y": 2, "q'uote": 3, 'd"q': 4, "back\\slash": 5}
        self.assertEqual(query(doc, "$['a.b']"), [1])
        self.assertEqual(query(doc, "$['x y']"), [2])
        self.assertEqual(query(doc, "$['q\\'uote']"), [3])
        self.assertEqual(query(doc, '$["d\\"q"]'), [4])
        self.assertEqual(query(doc, "$['back\\\\slash']"), [5])

    def test_recursive_descent_order(self):
        doc = {
            "id": 0,
            "a": {"id": 1},
            "b": {"id": 2, "child": {"id": 3}, "list": [{"id": 4}]},
        }
        self.assertEqual(query(doc, "$..id"), [0, 1, 2, 3, 4])
        self.assertEqual(query(doc, "$..missing"), [])

    def test_invalid_paths(self):
        bad = [
            "", "a.b", "$.", "$..", "$[", "$['a']extra", "$[-1]", "$[abc]",
            "$[]", "$['unterminated]", "$['bad\\q']", "$.a?", "$.a[0", "$.*a",
        ]
        for path in bad:
            with self.subTest(path=path):
                with self.assertRaises(ValueError):
                    query({"a": [1]}, path)


if __name__ == "__main__":
    unittest.main()
