import copy
import unittest

from solution import apply_patch


class TestApplyPatch(unittest.TestCase):
    def test_add_replace_remove(self):
        doc = {"a": 1, "nested": {"x": 1}, "arr": [1, 2]}
        ops = [
            {"op": "add", "path": "/b", "value": 2},
            {"op": "replace", "path": "/nested/x", "value": 9},
            {"op": "add", "path": "/arr/-", "value": 3},
            {"op": "add", "path": "/arr/1", "value": 99},
            {"op": "remove", "path": "/a"},
        ]
        out = apply_patch(doc, ops)
        self.assertEqual(out, {"b": 2, "nested": {"x": 9}, "arr": [1, 99, 2, 3]})
        self.assertEqual(doc, {"a": 1, "nested": {"x": 1}, "arr": [1, 2]})

    def test_pointer_escaping(self):
        doc = {"a/b": 1, "m~n": 2, "arr": [1, 2, 3]}
        out = apply_patch(
            doc,
            [
                {"op": "replace", "path": "/a~1b", "value": 10},
                {"op": "replace", "path": "/m~0n", "value": 20},
                {"op": "remove", "path": "/arr/1"},
            ],
        )
        self.assertEqual(out["a/b"], 10)
        self.assertEqual(out["m~n"], 20)
        self.assertEqual(out["arr"], [1, 3])
        with self.assertRaises(ValueError):
            apply_patch(doc, [{"op": "replace", "path": "/a~2b", "value": 1}])
        with self.assertRaises(ValueError):
            apply_patch(doc, [{"op": "replace", "path": "/a~", "value": 1}])

    def test_move_copy_test(self):
        doc = {"a": {"x": 1}, "b": [1, 2], "arr": [{"k": 1}]}
        out = apply_patch(
            doc,
            [
                {"op": "copy", "from": "/a", "path": "/c"},
                {"op": "copy", "from": "/arr/0", "path": "/arr/-"},
                {"op": "move", "from": "/b/0", "path": "/b/1"},
                {"op": "test", "path": "/a/x", "value": 1},
                {"op": "test", "path": "/b", "value": [2, 1]},
            ],
        )
        self.assertEqual(out["c"], {"x": 1})
        self.assertEqual(out["arr"], [{"k": 1}, {"k": 1}])
        self.assertEqual(out["b"], [2, 1])
        with self.assertRaises(ValueError):
            apply_patch(doc, [{"op": "test", "path": "/a/x", "value": 2}])
        with self.assertRaises(ValueError):
            apply_patch(doc, [{"op": "test", "path": "/missing", "value": 1}])
        with self.assertRaises(ValueError):
            apply_patch(doc, [{"op": "move", "from": "/a", "path": "/a/child"}])

    def test_root_and_empty_ops(self):
        doc = {"a": [1]}
        out = apply_patch(doc, [{"op": "replace", "path": "", "value": {"z": 1}}])
        self.assertEqual(out, {"z": 1})
        out["z"] = 2
        self.assertEqual(doc, {"a": [1]})
        same = apply_patch(doc, [])
        self.assertEqual(same, doc)
        same["a"].append(2)
        self.assertEqual(doc["a"], [1])

    def test_errors(self):
        doc = {"a": [1, 2], "o": {"k": 1}}
        cases = [
            [{"op": "remove", "path": "/missing"}],
            [{"op": "add", "path": "/a/5", "value": 1}],
            [{"op": "add", "path": "/missing/child", "value": 1}],
            [{"op": "replace", "path": "/a/x", "value": 1}],
            [{"op": "bogus", "path": "/o/k"}],
            [{"op": "add", "path": "a", "value": 1}],
            [{"op": "remove", "path": ""}],
            [{"op": "add", "path": "/a/01", "value": 1}],
            [{"op": "move", "from": "/missing", "path": "/o/k"}],
            [{"op": "copy", "from": "/missing", "path": "/o/k"}],
            [{"op": "add", "path": "/o/k"}],
            [{"path": "/o/k", "value": 1}],
        ]
        for ops in cases:
            with self.subTest(ops=ops):
                with self.assertRaises(ValueError):
                    apply_patch(copy.deepcopy(doc), ops)

    def test_many_operations(self):
        ops = [{"op": "add", "path": f"/k{i}", "value": i} for i in range(200)]
        ops += [{"op": "remove", "path": f"/k{i}"} for i in range(0, 200, 2)]
        out = apply_patch({}, ops)
        self.assertEqual(len(out), 100)
        self.assertEqual(out["k199"], 199)
        self.assertNotIn("k0", out)

    def test_empty_key_pointer_and_patch_sequence(self):
        self.assertEqual(apply_patch({}, [{"op": "add", "path": "/", "value": 1}]), {"": 1})
        doc = {"": [1, 2], "a": {"b": 1}}
        out = apply_patch(
            doc,
            [
                {"op": "test", "path": "/", "value": [1, 2]},
                {"op": "add", "path": "/", "value": 9},
                {"op": "replace", "path": "/a/b", "value": 2},
            ],
        )
        self.assertEqual(out, {"": 9, "a": {"b": 2}})
        self.assertEqual(doc, {"": [1, 2], "a": {"b": 1}})
        with self.assertRaises(ValueError):
            apply_patch(doc, [{"op": "remove", "path": "/a/missing"}])


if __name__ == "__main__":
    unittest.main()
