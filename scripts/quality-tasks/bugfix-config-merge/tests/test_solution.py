import copy
import unittest

from solution import deep_merge


class TestDeepMerge(unittest.TestCase):
    def test_nested_merge(self):
        base = {"a": 1, "nested": {"x": 1, "y": 2}}
        override = {"nested": {"y": 3, "z": 4}, "b": 5}
        self.assertEqual(
            deep_merge(base, override),
            {"a": 1, "b": 5, "nested": {"x": 1, "y": 3, "z": 4}},
        )

    def test_inputs_not_mutated(self):
        base = {"a": 1, "nested": {"x": 1}}
        override = {"nested": {"y": 2}, "list": [1, 2]}
        base_copy = copy.deepcopy(base)
        override_copy = copy.deepcopy(override)
        result = deep_merge(base, override)
        self.assertEqual(base, base_copy)
        self.assertEqual(override, override_copy)
        result["nested"]["x"] = 99
        self.assertEqual(base["nested"]["x"], 1)

    def test_lists_replaced_not_concatenated(self):
        self.assertEqual(deep_merge({"l": [1, 2]}, {"l": [3]}), {"l": [3]})

    def test_none_replaces_dict(self):
        self.assertEqual(deep_merge({"a": {"x": 1}}, {"a": None}), {"a": None})

    def test_empty_override_returns_copy(self):
        base = {"nested": {"x": 1}}
        result = deep_merge(base, {})
        self.assertEqual(result, base)
        self.assertIsNot(result, base)
        self.assertIsNot(result["nested"], base["nested"])


if __name__ == "__main__":
    unittest.main()
