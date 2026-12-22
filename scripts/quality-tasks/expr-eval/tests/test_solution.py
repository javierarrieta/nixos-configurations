import unittest

from solution import evaluate


class TestEvaluate(unittest.TestCase):
    def test_basic_precedence(self):
        self.assertEqual(evaluate("1 + 2 * 3"), 7)
        self.assertEqual(evaluate("(1 + 2) * 3"), 9)
        self.assertEqual(evaluate("10 - 4 - 3"), 3)
        self.assertEqual(evaluate("2 * (3 + (4 - 1))"), 12)

    def test_power_right_assoc_and_unary(self):
        self.assertEqual(evaluate("2^3^2"), 512)
        self.assertEqual(evaluate("-2^2"), -4)
        self.assertEqual(evaluate("(-2)^2"), 4)
        self.assertEqual(evaluate("2^0"), 1)
        self.assertEqual(evaluate("0^0"), 1)
        with self.assertRaises(ValueError):
            evaluate("2^-1")

    def test_division_modulo_and_unary(self):
        self.assertAlmostEqual(evaluate("7 / 2"), 3.5)
        self.assertEqual(evaluate("17 % 5"), 2)
        self.assertEqual(evaluate("-7 % 3"), 2)
        self.assertEqual(evaluate("--3"), 3)
        self.assertEqual(evaluate("+-3"), -3)
        self.assertEqual(evaluate("---3"), -3)
        self.assertAlmostEqual(evaluate("(4/2)^2"), 4.0)
        self.assertAlmostEqual(evaluate("10 / 2 / 5"), 1.0)

    def test_long_expression(self):
        self.assertEqual(evaluate(" + ".join(["1"] * 300)), 300)
        self.assertEqual(evaluate("(" * 40 + "1" + ")" * 40), 1)

    def test_whitespace_and_errors(self):
        self.assertEqual(evaluate("  1+ 2* 3 "), 7)
        self.assertEqual(evaluate("\t1 + ( 2 )\n"), 3)
        for bad in [
            "", "   ", "1+", "(1+2", "1+2)", "1 2", "1/0",
            "1%0", "1e3", "2**3", "a+1", "2^2.5", "()", "^2",
            "1//2", "1+*2", "1 ^ ^ 2",
        ]:
            with self.subTest(bad=bad):
                with self.assertRaises(ValueError):
                    evaluate(bad)


if __name__ == "__main__":
    unittest.main()
