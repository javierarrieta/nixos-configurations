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

    def test_deep_nesting(self):
        base = {"l1": {"l2": {"l3": {"keep": 1, "swap": 2}}}}
        override = {"l1": {"l2": {"l3": {"swap": 3}, "new": 4}}}
        out = deep_merge(base, override)
        self.assertEqual(out["l1"]["l2"]["l3"], {"keep": 1, "swap": 3})
        self.assertEqual(out["l1"]["l2"]["new"], 4)

    def test_inputs_not_mutated(self):
        base = {"a": 1, "nested": {"x": 1}}
        override = {"nested": {"y": 2}, "list": [1, 2]}
        base_copy = copy.deepcopy(base)
        override_copy = copy.deepcopy(override)
        result = deep_merge(base, override)
        self.assertEqual(base, base_copy)
        self.assertEqual(override, override_copy)
        result["nested"]["x"] = 99
        result["list"].append(3)
        self.assertEqual(base["nested"]["x"], 1)
        self.assertEqual(override["list"], [1, 2])

    def test_lists_replaced_not_concatenated(self):
        self.assertEqual(deep_merge({"l": [1, 2]}, {"l": [3]}), {"l": [3]})

    def test_none_and_dict_over_scalar(self):
        self.assertEqual(deep_merge({"a": {"x": 1}}, {"a": None}), {"a": None})
        self.assertEqual(deep_merge({"a": 1}, {"a": {"x": 2}}), {"a": {"x": 2}})
        self.assertEqual(deep_merge({"a": {"x": 1}}, {"a": 5}), {"a": 5})

    def test_empty_override_returns_copy(self):
        base = {"nested": {"x": 1}}
        result = deep_merge(base, {})
        self.assertEqual(result, base)
        self.assertIsNot(result, base)
        self.assertIsNot(result["nested"], base["nested"])

    def test_override_empty_dict_merges_empty(self):
        base = {"nested": {"x": 1}}
        self.assertEqual(deep_merge(base, {"nested": {}}), {"nested": {"x": 1}})


if __name__ == "__main__":
    unittest.main()
