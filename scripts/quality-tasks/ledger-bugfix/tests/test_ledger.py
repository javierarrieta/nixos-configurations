import unittest

from ledger import Ledger


class TestLedger(unittest.TestCase):
    def test_basic_post_and_ids(self):
        ledger = Ledger(initial_balances={"bank": 100})
        self.assertTrue(ledger.post("t2", [("bank", -30), ("a", 30)]))
        self.assertTrue(ledger.post("t1", [("a", -20), ("b", 20)]))
        self.assertEqual(ledger.balance("bank"), 70)
        self.assertEqual(ledger.balance("a"), 10)
        self.assertEqual(ledger.balance("b"), 20)
        self.assertEqual(ledger.posted_ids(), ["t1", "t2"])

    def test_initial_balances_copied(self):
        initial = {"a": 10}
        ledger = Ledger(initial_balances=initial)
        ledger.post("t", [("a", -5), ("b", 5)])
        self.assertEqual(initial, {"a": 10})
        self.assertEqual(ledger.balance("a"), 5)

    def test_unbalanced_is_atomic(self):
        ledger = Ledger()
        with self.assertRaises(ValueError):
            ledger.post("bad", [("a", 10), ("b", -5)])
        self.assertEqual(ledger.balance("a"), 0)
        self.assertEqual(ledger.balance("b"), 0)
        self.assertEqual(ledger.posted_ids(), [])

    def test_negative_is_atomic(self):
        ledger = Ledger(initial_balances={"a": 10})
        with self.assertRaises(ValueError):
            ledger.post("bad", [("c", 5), ("a", -15)])
        self.assertEqual(ledger.balance("a"), 10)
        self.assertEqual(ledger.balance("c"), 0)
        self.assertEqual(ledger.posted_ids(), [])

    def test_allow_negative(self):
        ledger = Ledger(allow_negative=True)
        self.assertTrue(ledger.post("t", [("a", 5), ("b", -5)]))
        self.assertEqual(ledger.balance("b"), -5)

    def test_idempotent_replay_and_conflict(self):
        ledger = Ledger(allow_negative=True)
        entries = [("a", 5), ("b", -5)]
        self.assertTrue(ledger.post("t1", entries))
        self.assertFalse(ledger.post("t1", entries))
        self.assertEqual(ledger.balance("a"), 5)
        with self.assertRaises(ValueError) as ctx:
            ledger.post("t1", [("a", 6), ("b", -6)])
        self.assertIn("conflict", str(ctx.exception))
        self.assertEqual(ledger.balance("a"), 5)
        self.assertEqual(ledger.posted_ids(), ["t1"])

    def test_multiple_entries_same_account(self):
        ledger = Ledger(allow_negative=True)
        self.assertTrue(ledger.post("t", [("a", 10), ("a", 5), ("b", -15)]))
        self.assertEqual(ledger.balance("a"), 15)
        self.assertEqual(ledger.balance("b"), -15)

    def test_generator_entries_and_no_mutation_on_reject(self):
        ledger = Ledger(initial_balances={"b": 20})
        self.assertTrue(ledger.post("ok", [("b", -5), ("c", 5)]))
        with self.assertRaises(ValueError):
            ledger.post("bad", (x for x in [("b", -30), ("c", 30)]))
        self.assertEqual(ledger.balance("b"), 15)
        self.assertEqual(ledger.balance("c"), 5)
        self.assertEqual(ledger.posted_ids(), ["ok"])

    def test_failed_tx_id_can_be_reused(self):
        ledger = Ledger(initial_balances={"a": 10})
        with self.assertRaises(ValueError):
            ledger.post("t1", [("a", 20), ("b", -20)])
        self.assertTrue(ledger.post("t1", [("a", -10), ("b", 10)]))
        self.assertEqual(ledger.balance("b"), 10)
        self.assertEqual(ledger.posted_ids(), ["t1"])

    def test_replay_after_later_transactions(self):
        ledger = Ledger(allow_negative=True)
        entries = [("a", 5), ("b", -5)]
        self.assertTrue(ledger.post("t1", entries))
        self.assertTrue(ledger.post("t2", [("b", 10), ("c", -10)]))
        self.assertFalse(ledger.post("t1", entries))
        self.assertEqual(ledger.balance("a"), 5)
        self.assertEqual(ledger.balance("b"), 5)
        self.assertEqual(ledger.balance("c"), -10)
        self.assertEqual(ledger.posted_ids(), ["t1", "t2"])

    def test_conflict_does_not_mutate_on_used_id(self):
        ledger = Ledger(initial_balances={"a": 100})
        ledger.post("t1", [("a", -10), ("b", 10)])
        with self.assertRaises(ValueError) as ctx:
            ledger.post("t1", [("a", -20), ("b", 20)])
        self.assertIn("conflict", str(ctx.exception))
        self.assertEqual(ledger.balance("a"), 90)
        self.assertEqual(ledger.balance("b"), 10)
        self.assertEqual(ledger.posted_ids(), ["t1"])


if __name__ == "__main__":
    unittest.main()
