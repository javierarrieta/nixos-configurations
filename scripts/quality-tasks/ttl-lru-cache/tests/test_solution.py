import unittest

from solution import TTLCache


class TestTTLCache(unittest.TestCase):
    def test_expiry_boundary(self):
        c = TTLCache(3, 5)
        c.put("a", 1, 0)
        self.assertEqual(c.get("a", 4.999), 1)
        self.assertIsNone(c.get("a", 5))
        self.assertIsNone(c.get("a", 6))

    def test_get_does_not_extend_ttl(self):
        c = TTLCache(2, 10)
        c.put("a", 1, 0)
        self.assertEqual(c.get("a", 4), 1)
        self.assertIsNone(c.get("a", 10))

    def test_update_resets_ttl_and_marks_mru(self):
        c = TTLCache(2, 10)
        c.put("a", 1, 0)
        c.put("b", 2, 1)
        c.put("a", 10, 5)  # refresh a, a becomes MRU
        c.put("c", 3, 6)  # evicts b
        self.assertIsNone(c.get("b", 6))
        self.assertEqual(c.get("a", 14), 10)
        self.assertEqual(c.get("c", 14), 3)

    def test_get_marks_mru(self):
        c = TTLCache(2, 100)
        c.put("a", 1, 0)
        c.put("b", 2, 1)
        self.assertEqual(c.get("a", 2), 1)
        c.put("c", 3, 3)  # evicts b
        self.assertIsNone(c.get("b", 3))
        self.assertEqual(c.get("a", 3), 1)
        self.assertEqual(c.get("c", 3), 3)

    def test_expired_entries_free_capacity(self):
        c = TTLCache(1, 5)
        c.put("a", 1, 0)
        c.put("b", 2, 10)  # a expired, purged; no eviction of live b
        self.assertIsNone(c.get("a", 10))
        self.assertEqual(c.get("b", 10), 2)

    def test_zero_capacity_and_bad_args(self):
        c = TTLCache(0, 5)
        c.put("a", 1, 0)
        self.assertIsNone(c.get("a", 1))
        with self.assertRaises(ValueError):
            TTLCache(1, 0)
        with self.assertRaises(ValueError):
            TTLCache(1, -1)

    def test_backwards_now_raises(self):
        c = TTLCache(2, 5)
        c.put("a", 1, 10)
        with self.assertRaises(ValueError):
            c.get("a", 9)
        with self.assertRaises(ValueError):
            c.put("b", 2, 9)

    def test_multiple_expired_purged_and_missing_key(self):
        c = TTLCache(3, 5)
        c.put("a", 1, 0)
        c.put("b", 2, 1)
        c.put("c", 3, 2)
        self.assertIsNone(c.get("missing", 10))
        c.put("d", 4, 10)
        self.assertIsNone(c.get("a", 10))
        self.assertIsNone(c.get("b", 10))
        self.assertIsNone(c.get("c", 10))
        self.assertEqual(c.get("d", 10), 4)
        self.assertIsNone(c.get("missing", 10.5))
        with self.assertRaises(ValueError):
            c.get("a", 10)

    def test_randomized_against_oracle(self):
        import random
        from collections import OrderedDict

        rng = random.Random(11)
        cap, ttl = 3, 5
        c = TTLCache(cap, ttl)
        oracle = OrderedDict()
        now = 0.0
        counter = 0
        for _ in range(200):
            now += rng.choice([0, 0.5, 1, 2])
            for k in [k for k, (_v, exp) in oracle.items() if exp <= now]:
                del oracle[k]
            key = rng.choice(["a", "b", "c", "d", "e"])
            if rng.random() < 0.4:
                got = c.get(key, now)
                if key in oracle:
                    expected = oracle[key][0]
                    oracle.move_to_end(key)
                else:
                    expected = None
                self.assertEqual(got, expected)
            else:
                counter += 1
                c.put(key, counter, now)
                if key in oracle:
                    oracle.move_to_end(key)
                oracle[key] = (counter, now + ttl)
                if len(oracle) > cap:
                    oracle.popitem(last=False)


if __name__ == "__main__":
    unittest.main()
