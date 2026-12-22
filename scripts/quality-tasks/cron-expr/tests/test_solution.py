import unittest
from datetime import datetime

from solution import cron_matches


class TestCronMatches(unittest.TestCase):
    def test_every_minute(self):
        self.assertTrue(cron_matches("* * * * *", datetime(2026, 12, 22, 13, 37)))

    def test_minute_hour_lists_ranges_steps(self):
        self.assertTrue(cron_matches("*/15 * * * *", datetime(2026, 12, 22, 9, 45)))
        self.assertFalse(cron_matches("*/15 * * * *", datetime(2026, 12, 22, 9, 46)))
        self.assertTrue(cron_matches("10-20/5 * * * *", datetime(2026, 12, 22, 9, 20)))
        self.assertFalse(cron_matches("10-20/5 * * * *", datetime(2026, 12, 22, 9, 21)))
        self.assertTrue(cron_matches("1,30,59 * * * *", datetime(2026, 12, 22, 9, 30)))
        self.assertTrue(cron_matches("0 9-17 * * *", datetime(2026, 12, 22, 17, 0)))
        self.assertFalse(cron_matches("0 9-17 * * *", datetime(2026, 12, 22, 18, 0)))

    def test_month_names(self):
        self.assertTrue(cron_matches("0 0 15 jan-mar *", datetime(2026, 3, 15, 0, 0)))
        self.assertFalse(cron_matches("0 0 15 jan-mar *", datetime(2026, 4, 15, 0, 0)))
        self.assertTrue(cron_matches("0 0 1 JAN,jul *", datetime(2026, 7, 1, 0, 0)))

    def test_day_of_week_names(self):
        # 2026-12-22 is a Tuesday, 2026-12-26 a Saturday, 2026-12-27 a Sunday
        self.assertTrue(cron_matches("0 9 * * mon-fri", datetime(2026, 12, 22, 9, 0)))
        self.assertFalse(cron_matches("0 9 * * mon-fri", datetime(2026, 12, 26, 9, 0)))
        self.assertTrue(cron_matches("0 9 * * sat", datetime(2026, 12, 26, 9, 0)))
        self.assertTrue(cron_matches("0 9 * * sun", datetime(2026, 12, 27, 9, 0)))
        self.assertTrue(cron_matches("0 9 * * 0", datetime(2026, 12, 27, 9, 0)))
        self.assertTrue(cron_matches("0 9 * * 6", datetime(2026, 12, 26, 9, 0)))

    def test_dom_dow_or_semantics(self):
        # Dec 13 2026 is Sunday, Dec 18 2026 is Friday, Dec 15 2026 is Tuesday
        expr = "0 0 13 * fri"
        self.assertTrue(cron_matches(expr, datetime(2026, 12, 13, 0, 0)))   # day 13
        self.assertTrue(cron_matches(expr, datetime(2026, 12, 18, 0, 0)))   # Friday
        self.assertFalse(cron_matches(expr, datetime(2026, 12, 15, 0, 0)))  # neither
        self.assertTrue(cron_matches("0 0 13 * *", datetime(2026, 12, 13, 0, 0)))
        self.assertFalse(cron_matches("0 0 13 * *", datetime(2026, 12, 18, 0, 0)))
        self.assertTrue(cron_matches("0 0 * * 5", datetime(2026, 12, 18, 0, 0)))
        self.assertFalse(cron_matches("0 0 * * 5", datetime(2026, 12, 13, 0, 0)))

    def test_invalid_expressions(self):
        bad = [
            "* * * *", "* * * * * *", "60 * * * *", "* 24 * * *",
            "* * 0 * *", "* * 32 * *", "* * * 13 *", "* * * * 7",
            "10-5 * * * *", "*/0 * * * *", "*/-1 * * * *", "5/2 * * * *",
            "1,,2 * * * *", "* * * * foo", "1-2-3 * * * *", "",
        ]
        for expr in bad:
            with self.subTest(expr=expr):
                with self.assertRaises(ValueError):
                    cron_matches(expr, datetime(2026, 12, 22, 0, 0))

    def test_extra_whitespace_accepted(self):
        self.assertTrue(cron_matches("  *  *  *  *  *  ", datetime(2026, 12, 22, 1, 2)))

    def test_case_insensitive_names_lists_and_steps(self):
        self.assertTrue(cron_matches("0 9 * * MON,WED-FRI", datetime(2026, 12, 23, 9, 0)))
        self.assertFalse(cron_matches("0 9 * * MON,WED-FRI", datetime(2026, 12, 26, 9, 0)))
        self.assertTrue(cron_matches("0 0 1 jan-dec/3 *", datetime(2026, 4, 1, 0, 0)))
        self.assertFalse(cron_matches("0 0 1 jan-dec/3 *", datetime(2026, 5, 1, 0, 0)))
        self.assertTrue(cron_matches("0 0 1 */2 *", datetime(2026, 3, 1, 0, 0)))
        self.assertFalse(cron_matches("0 0 1 */2 *", datetime(2026, 2, 1, 0, 0)))
        # */1 is not literally '*', so DOM/DOW OR semantics apply
        self.assertTrue(cron_matches("0 0 1 * */1", datetime(2026, 12, 15, 0, 0)))


if __name__ == "__main__":
    unittest.main()
