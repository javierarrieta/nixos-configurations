import unittest

from solution import matches


class TestRegexLite(unittest.TestCase):
    def test_literals_and_search(self):
        self.assertTrue(matches("bc", "abcd"))
        self.assertFalse(matches("bd", "abcd"))
        self.assertTrue(matches("", "anything"))
        self.assertTrue(matches("", ""))

    def test_dot_and_quantifiers(self):
        self.assertTrue(matches("a.c", "xabcx"))
        self.assertFalse(matches("a.c", "xacx"))
        self.assertTrue(matches("a*", "bbb"))
        self.assertTrue(matches("a+", "aaa"))
        self.assertTrue(matches("a+", "baa"))
        self.assertFalse(matches("a+", "bbb"))
        self.assertTrue(matches("ab?c", "ac"))
        self.assertTrue(matches("ab?c", "abc"))
        self.assertFalse(matches("ab?c", "abbc"))
        self.assertTrue(matches("a*a", "aaa"))
        self.assertTrue(matches(".*", ""))
        self.assertTrue(matches("a*b*c", "aabbbc"))
        self.assertFalse(matches("a*b*c", "aabbb"))
        self.assertTrue(matches("a?b?c?", ""))
        self.assertFalse(matches("a?b?c", ""))
        self.assertTrue(matches("a.c", "a\nc"))

    def test_anchors(self):
        self.assertTrue(matches("^abc$", "abc"))
        self.assertFalse(matches("^abc$", "xabc"))
        self.assertTrue(matches("^abc", "abcdef"))
        self.assertFalse(matches("^abc", "xabc"))
        self.assertTrue(matches("abc$", "xabc"))
        self.assertFalse(matches("abc$", "abcx"))
        self.assertTrue(matches("^$", ""))
        self.assertFalse(matches("^$", "a"))
        self.assertTrue(matches("^", "abc"))
        self.assertTrue(matches("$", "abc"))
        self.assertTrue(matches("^.*$", "abc"))
        self.assertTrue(matches("^a+$", "aaa"))
        self.assertFalse(matches("^a+$", "aaab"))
        self.assertTrue(matches("a.?b", "ab"))
        self.assertTrue(matches("a.?b", "acb"))
        self.assertFalse(matches("a.?b", "accb"))

    def test_escapes(self):
        self.assertTrue(matches(r"\.", "a.b"))
        self.assertFalse(matches(r"\.", "axb"))
        self.assertTrue(matches(r"a\*b", "a*b"))
        self.assertFalse(matches(r"a\*b", "aab"))
        self.assertTrue(matches(r"\^a\$", "^a$"))
        self.assertTrue(matches(r"\\", "a\\b"))

    def test_no_exponential_backtracking(self):
        self.assertFalse(matches("a*a*a*a*a*a*b", "a" * 120))
        self.assertTrue(matches("a*a*a*a*a*a*b", "a" * 120 + "b"))

    def test_invalid_patterns(self):
        for bad in ["*a", "a**", "a\\", "a^b", "a$b", r"\d", "?", "a+*", "+a"]:
            with self.subTest(bad=bad):
                with self.assertRaises(ValueError):
                    matches(bad, "x")


if __name__ == "__main__":
    unittest.main()
