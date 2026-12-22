import unittest

from solution import compare_versions


class TestCompareVersions(unittest.TestCase):
    def test_core_ordering(self):
        self.assertEqual(compare_versions("1.0.0", "1.0.0"), 0)
        self.assertEqual(compare_versions("1.0.1", "1.0.0"), 1)
        self.assertEqual(compare_versions("2.0.0", "1.9.9"), 1)
        self.assertEqual(compare_versions("1.2.0", "1.10.0"), -1)
        self.assertEqual(compare_versions("0.0.0", "0.0.1"), -1)

    def test_build_ignored(self):
        self.assertEqual(compare_versions("1.0.0+build.1", "1.0.0"), 0)
        self.assertEqual(compare_versions("1.0.0+a", "1.0.0+b"), 0)
        self.assertEqual(compare_versions("1.0.0-alpha+001", "1.0.0-alpha"), 0)

    def test_prerelease_precedence_chain(self):
        chain = [
            "1.0.0-alpha",
            "1.0.0-alpha.1",
            "1.0.0-alpha.beta",
            "1.0.0-beta",
            "1.0.0-beta.2",
            "1.0.0-beta.11",
            "1.0.0-rc.1",
            "1.0.0",
        ]
        for i in range(len(chain) - 1):
            with self.subTest(a=chain[i], b=chain[i + 1]):
                self.assertEqual(compare_versions(chain[i], chain[i + 1]), -1)
                self.assertEqual(compare_versions(chain[i + 1], chain[i]), 1)

    def test_numeric_below_alphanumeric_and_lexical(self):
        self.assertEqual(compare_versions("1.0.0-1", "1.0.0-alpha"), -1)
        self.assertEqual(compare_versions("1.0.0-B", "1.0.0-a"), -1)
        self.assertEqual(compare_versions("1.0.0-alpha.1.2", "1.0.0-alpha.1"), 1)

    def test_invalid(self):
        for bad in [
            "", "1.0", "1.0.x", "1.0.0-", "1.0.0+", "1.0.0-alpha..1",
            "v1.0.0", "1..0", "1.0.0+build..1", "1.0.0-alpha_1",
        ]:
            with self.subTest(bad=bad):
                with self.assertRaises(ValueError):
                    compare_versions(bad, "1.0.0")


if __name__ == "__main__":
    unittest.main()
