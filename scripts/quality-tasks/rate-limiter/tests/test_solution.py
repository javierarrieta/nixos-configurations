import unittest

from solution import SlidingWindowLimiter


class TestSlidingWindowLimiter(unittest.TestCase):
    def test_basic_limit(self):
        lim = SlidingWindowLimiter(2, 10)
        self.assertTrue(lim.allow(0))
        self.assertTrue(lim.allow(1))
        self.assertFalse(lim.allow(2))  # denied calls do not consume quota
        self.assertTrue(lim.allow(10))  # t=0 expired (0 not > 0), t=1 still inside
        self.assertFalse(lim.allow(10.5))

    def test_boundary_exact_expiry(self):
        lim = SlidingWindowLimiter(1, 5)
        self.assertTrue(lim.allow(0))
        self.assertFalse(lim.allow(4.999))
        self.assertTrue(lim.allow(5))

    def test_denied_not_recorded(self):
        lim = SlidingWindowLimiter(1, 10)
        self.assertTrue(lim.allow(0))
        self.assertFalse(lim.allow(5))
        self.assertFalse(lim.allow(9))
        self.assertTrue(lim.allow(10))

    def test_backwards_and_bad_ctor(self):
        lim = SlidingWindowLimiter(1, 5)
        lim.allow(10)
        with self.assertRaises(ValueError):
            lim.allow(9)
        with self.assertRaises(ValueError):
            SlidingWindowLimiter(0, 5)
        with self.assertRaises(ValueError):
            SlidingWindowLimiter(1, 0)


if __name__ == "__main__":
    unittest.main()
