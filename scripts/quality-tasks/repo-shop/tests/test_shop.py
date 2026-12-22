import unittest

from shop.cart import Cart
from shop.discounts import apply_code
from shop.money import parse_cents


class TestMoneyAndDiscounts(unittest.TestCase):
    def test_parse_cents_existing(self):
        self.assertEqual(parse_cents("12.34"), 1234)
        self.assertEqual(parse_cents("1"), 100)
        self.assertEqual(parse_cents(" 0.5 "), 50)

    def test_parse_cents_exact_precision_and_errors(self):
        self.assertEqual(parse_cents("19.99"), 1999)
        self.assertEqual(parse_cents("0.07"), 7)
        self.assertEqual(parse_cents("0"), 0)
        for bad in ["", "  ", "-1.00", "1.234", "abc", "1e3"]:
            with self.subTest(bad=bad):
                with self.assertRaises(ValueError):
                    parse_cents(bad)

    def test_apply_code_semantics(self):
        self.assertEqual(apply_code(1000, "percent:10"), 900)
        self.assertEqual(apply_code(1, "percent:50"), 0)     # 0.5 cent rounds up to 1
        self.assertEqual(apply_code(101, "percent:50"), 50)  # 50.5 cent discount rounds up to 51
        self.assertEqual(apply_code(500, "fixed:200"), 300)
        self.assertEqual(apply_code(100, "fixed:500"), 0)
        for bad in ["percent:101", "percent:-1", "fixed:-5", "bogus:1", "percent:x", ""]:
            with self.subTest(bad=bad):
                with self.assertRaises(ValueError):
                    apply_code(1000, bad)


class TestCart(unittest.TestCase):
    def test_existing_basics(self):
        c = Cart()
        c.add_item("a", 2, 100)
        c.add_item("b", 1, 50)
        self.assertEqual(c.subtotal_cents(), 250)
        self.assertEqual(c.total_cents(), 250)
        c.remove_item("a")
        self.assertEqual(c.subtotal_cents(), 50)
        c.remove_item("missing")  # no-op

    def test_merge_sort_and_validation(self):
        c = Cart()
        c.add_item("b", 1, 100)
        c.add_item("a", 2, 50)
        c.add_item("b", 3, 200)
        self.assertEqual(c.items(), [("a", 2, 50), ("b", 4, 200)])
        self.assertEqual(c.subtotal_cents(), 900)
        for sku, qty, price in [("x", 0, 100), ("x", -1, 100), ("x", 1, -1)]:
            with self.subTest(sku=sku, qty=qty, price=price):
                with self.assertRaises(ValueError):
                    c.add_item(sku, qty, price)

    def test_discounts_sequential_and_atomic(self):
        c = Cart()
        c.add_item("a", 1, 1000)
        c.apply_discounts(["fixed:100", "percent:10"])
        # 1000 - 100 = 900; 10% of 900 = 90; total 810
        self.assertEqual(c.discount_cents, 190)
        self.assertEqual(c.total_cents(), 810)
        with self.assertRaises(ValueError):
            c.apply_discounts(["percent:10", "bad:1"])
        self.assertEqual(c.discount_cents, 190)
        self.assertEqual(c.total_cents(), 810)
        c.apply_discounts(iter(["percent:50"]))
        self.assertEqual(c.total_cents(), 500)

    def test_mutation_clears_discount(self):
        c = Cart()
        c.add_item("a", 1, 1000)
        c.apply_discounts(["percent:20"])
        self.assertEqual(c.total_cents(), 800)
        c.add_item("b", 1, 200)
        self.assertEqual(c.discount_cents, 0)
        self.assertEqual(c.total_cents(), 1200)
        c.apply_discounts(["fixed:100"])
        c.remove_item("b")
        self.assertEqual(c.discount_cents, 0)
        self.assertEqual(c.total_cents(), 1000)

    def test_more_discount_and_money_edges(self):
        c = Cart()
        c.add_item("a", 1, 1000)
        c.apply_discounts(["percent:10", "percent:10"])
        self.assertEqual(c.discount_cents, 190)
        self.assertEqual(c.total_cents(), 810)
        c.add_item("a", 1, 500)
        self.assertEqual(c.items(), [("a", 2, 500)])
        self.assertEqual(c.subtotal_cents(), 1000)
        self.assertEqual(parse_cents("123456789.99"), 12345678999)
        self.assertEqual(parse_cents("0001.50"), 150)
        for bad in ["0.001", "-0.1", "+1", "1.", "  "]:
            with self.subTest(bad=bad):
                with self.assertRaises(ValueError):
                    parse_cents(bad)
        items = c.items()
        items.clear()
        self.assertEqual(len(c.items()), 1)


if __name__ == "__main__":
    unittest.main()
