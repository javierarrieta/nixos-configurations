import unittest

from solution import IntervalSet


class TestIntervalSet(unittest.TestCase):
    def test_construct_normalizes(self):
        s = IntervalSet([(5, 7), (1, 3), (3, 5), (10, 10)])
        self.assertEqual(s.intervals, [(1, 7)])
        self.assertEqual(IntervalSet([(1, 2), (4, 5)]).intervals, [(1, 2), (4, 5)])

    def test_add_merges_touching_and_nested(self):
        s = IntervalSet()
        s.add(1, 3)
        s.add(5, 8)
        s.add(2, 5)
        self.assertEqual(s.intervals, [(1, 8)])
        s.add(4, 5)
        self.assertEqual(s.intervals, [(1, 8)])
        s.add(-5, 1)
        s.add(8, 10)
        self.assertEqual(s.intervals, [(-5, 10)])

    def test_remove_splits_and_trims(self):
        s = IntervalSet([(1, 10)])
        s.remove(3, 5)
        self.assertEqual(s.intervals, [(1, 3), (5, 10)])
        s.remove(0, 2)
        self.assertEqual(s.intervals, [(2, 3), (5, 10)])
        s.remove(8, 12)
        self.assertEqual(s.intervals, [(2, 3), (5, 8)])
        s.remove(2, 8)
        self.assertEqual(s.intervals, [])
        s = IntervalSet([(0, 3), (10, 15)])
        s.remove(1, 12)
        self.assertEqual(s.intervals, [(0, 1), (12, 15)])

    def test_contains_boundaries(self):
        s = IntervalSet([(1, 3), (5, 7)])
        self.assertTrue(s.contains(1))
        self.assertTrue(s.contains(2))
        self.assertFalse(s.contains(3))
        self.assertFalse(s.contains(4))
        self.assertTrue(s.contains(5))
        self.assertFalse(s.contains(7))
        self.assertFalse(s.contains(0))

    def test_returned_list_is_copy(self):
        s = IntervalSet([(1, 2)])
        out = s.intervals
        out.append((9, 10))
        self.assertEqual(s.intervals, [(1, 2)])

    def test_invalid(self):
        with self.assertRaises(ValueError):
            IntervalSet([(2, 1)])
        s = IntervalSet()
        with self.assertRaises(ValueError):
            s.add(3, 2)
        with self.assertRaises(ValueError):
            s.remove(3, 2)
        s.add(4, 4)
        s.remove(4, 4)
        self.assertEqual(IntervalSet([(-3, -1)]).intervals, [(-3, -1)])

    def test_many_operations(self):
        s = IntervalSet()
        for i in range(500):
            s.add(i * 2, i * 2 + 1)
        self.assertEqual(len(s.intervals), 500)
        for i in range(500):
            s.add(i * 2 + 1, (i + 1) * 2)
        self.assertEqual(s.intervals, [(0, 1000)])
        s.remove(100, 900)
        self.assertEqual(s.intervals, [(0, 100), (900, 1000)])

    def test_randomized_against_oracle(self):
        import random

        rng = random.Random(7)
        s = IntervalSet()
        points = set()
        for _ in range(250):
            a = rng.randint(-15, 15)
            b = rng.randint(-15, 15)
            if a > b:
                a, b = b, a
            if rng.random() < 0.5:
                s.add(a, b)
                points.update(range(a, b))
            else:
                s.remove(a, b)
                points.difference_update(range(a, b))
            expected = []
            for x in sorted(points):
                if expected and expected[-1][1] == x:
                    expected[-1] = (expected[-1][0], x + 1)
                else:
                    expected.append((x, x + 1))
            self.assertEqual(s.intervals, expected)
            for x in range(-16, 17):
                self.assertEqual(s.contains(x), x in points)


if __name__ == "__main__":
    unittest.main()
