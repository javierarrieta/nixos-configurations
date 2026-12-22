import unittest

from solution import merge_intervals


class TestMergeIntervals(unittest.TestCase):
    def test_empty(self):
        self.assertEqual(merge_intervals([]), [])

    def test_single(self):
        self.assertEqual(merge_intervals([(2, 5)]), [(2, 5)])

    def test_overlap_unsorted(self):
        self.assertEqual(merge_intervals([(8, 10), (1, 3), (2, 6)]), [(1, 6), (8, 10)])

    def test_touching_merges(self):
        self.assertEqual(merge_intervals([(1, 2), (2, 3)]), [(1, 3)])

    def test_nested_and_contained(self):
        self.assertEqual(merge_intervals([(1, 10), (2, 3), (4, 5)]), [(1, 10)])

    def test_negative_and_zero_length(self):
        self.assertEqual(merge_intervals([(-5, -1), (-3, 0), (0, 0)]), [(-5, 0)])

    def test_invalid_raises(self):
        with self.assertRaises(ValueError):
            merge_intervals([(1, 3), (5, 4)])


if __name__ == "__main__":
    unittest.main()
