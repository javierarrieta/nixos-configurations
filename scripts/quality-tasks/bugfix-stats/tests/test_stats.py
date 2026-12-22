import unittest

import stats


class TestStats(unittest.TestCase):
    def test_mean_basic(self):
        self.assertAlmostEqual(stats.mean([1, 2, 3, 4]), 2.5)
        self.assertAlmostEqual(stats.mean([-2, 0, 2]), 0.0)
        self.assertAlmostEqual(stats.mean([1.5, 2.5]), 2.0)

    def test_mean_empty_raises(self):
        with self.assertRaises(ValueError):
            stats.mean([])

    def test_median_odd(self):
        self.assertEqual(stats.median([5, 1, 3]), 3)
        self.assertEqual(stats.median([-5, -1, -3]), -3)
        self.assertEqual(stats.median([7]), 7)

    def test_median_even(self):
        self.assertEqual(stats.median([1, 2, 3, 4]), 2.5)
        self.assertEqual(stats.median([10, 2]), 6)
        self.assertEqual(stats.median([-10, -2]), -6)

    def test_median_empty_raises(self):
        with self.assertRaises(ValueError):
            stats.median([])

    def test_mode_unique(self):
        self.assertEqual(stats.mode([1, 2, 2, 3]), 2)
        self.assertEqual(stats.mode([-5, -2, -2]), -2)

    def test_mode_tie_smallest(self):
        self.assertEqual(stats.mode([5, 5, 2, 2, 9]), 2)
        self.assertEqual(stats.mode([3, 1, 3, 1]), 1)
        self.assertEqual(stats.mode([-1, -5, -1, -5]), -5)

    def test_mode_empty_raises(self):
        with self.assertRaises(ValueError):
            stats.mode([])


if __name__ == "__main__":
    unittest.main()
