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
        c.put("c", 3)  # evicts b
        self.assertEqual(c.get("a"), 10)
        self.assertIsNone(c.get("b"))

    def test_zero_and_negative_capacity(self):
        for cap in (0, -1):
            c = LRUCache(cap)
            c.put("a", 1)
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


if __name__ == "__main__":
    unittest.main()
