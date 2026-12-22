import unittest

from solution import LRUCache


class TestLRUCache(unittest.TestCase):
    def test_basic_eviction(self):
        c = LRUCache(2)
        c.put("a", 1)
        c.put("b", 2)
        self.assertEqual(c.get("a"), 1)  # a becomes MRU
        c.put("c", 3)  # evicts b
        self.assertIsNone(c.get("b"))
        self.assertEqual(c.get("a"), 1)
        self.assertEqual(c.get("c"), 3)

    def test_update_counts_as_use(self):
        c = LRUCache(2)
        c.put("a", 1)
        c.put("b", 2)
        c.put("a", 10)  # update a, a becomes MRU
        self.assertEqual(c.get("a"), 10)
        c.put("c", 3)  # evicts b
        self.assertIsNone(c.get("b"))
        self.assertEqual(c.get("a"), 10)
        self.assertEqual(c.get("c"), 3)

    def test_repeated_put_same_key_no_growth(self):
        c = LRUCache(2)
        c.put("a", 1)
        c.put("b", 2)
        c.put("b", 20)
        c.put("b", 21)
        self.assertEqual(c.get("a"), 1)
        self.assertEqual(c.get("b"), 21)

    def test_missing_key_does_not_evict(self):
        c = LRUCache(2)
        c.put("a", 1)
        c.put("b", 2)
        self.assertIsNone(c.get("z"))
        c.put("c", 3)  # still evicts a
        self.assertIsNone(c.get("a"))
        self.assertEqual(c.get("b"), 2)
        self.assertEqual(c.get("c"), 3)

    def test_zero_and_negative_capacity(self):
        for cap in (0, -1):
            c = LRUCache(cap)
            c.put("a", 1)
            self.assertIsNone(c.get("a"))
            c.put("a", 2)
            self.assertIsNone(c.get("a"))

    def test_capacity_one(self):
        c = LRUCache(1)
        c.put("x", 1)
        c.put("y", 2)
        self.assertIsNone(c.get("x"))
        self.assertEqual(c.get("y"), 2)

    def test_missing_key_none(self):
        c = LRUCache(3)
        self.assertIsNone(c.get("nope"))
        self.assertIsNone(c.get("nope"))

    def test_longer_sequence(self):
        c = LRUCache(3)
        for k in ["a", "b", "c"]:
            c.put(k, k.upper())
        self.assertEqual(c.get("b"), "B")
        c.put("d", "D")  # evicts a
        self.assertIsNone(c.get("a"))
        c.get("c")
        c.put("e", "E")  # evicts b
        self.assertIsNone(c.get("b"))
        self.assertEqual(c.get("d"), "D")
        self.assertEqual(c.get("e"), "E")


if __name__ == "__main__":
    unittest.main()
