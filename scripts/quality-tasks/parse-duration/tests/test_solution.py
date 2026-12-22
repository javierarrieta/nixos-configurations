import unittest

from solution import parse_duration


class TestParseDuration(unittest.TestCase):
    def test_units(self):
        self.assertEqual(parse_duration("45s"), 45)
        self.assertEqual(parse_duration("2m"), 120)
        self.assertEqual(parse_duration("1h"), 3600)
        self.assertEqual(parse_duration("1d"), 86400)

    def test_compound(self):
        self.assertEqual(parse_duration("1h30m"), 5400)
        self.assertEqual(parse_duration("1d2h3m4s"), 93784)
        self.assertEqual(parse_duration("2m3s"), 123)
        self.assertEqual(parse_duration("1h30m15s"), 5415)

    def test_whitespace_and_zero(self):
        self.assertEqual(parse_duration(" 10s "), 10)
        self.assertEqual(parse_duration("\t2m\n"), 120)
        self.assertEqual(parse_duration("0s"), 0)
        self.assertEqual(parse_duration("1d0s"), 86400)

    def test_repeated_units_and_leading_zero(self):
        self.assertEqual(parse_duration("1h1h"), 7200)
        self.assertEqual(parse_duration("01m"), 60)

    def test_invalid(self):
        for bad in [
            "", "   ", "10", "5x", "1.5h", "-5s", "+5s", "1h 30m",
            "h30m", "1hs", "1H", "1m30", "30s-",
        ]:
            with self.subTest(bad=bad):
                with self.assertRaises(ValueError):
                    parse_duration(bad)


if __name__ == "__main__":
    unittest.main()
