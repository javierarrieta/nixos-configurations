import unittest

from solution import expand_args


class TestExpandArgs(unittest.TestCase):
    def test_whitespace(self):
        self.assertEqual(expand_args("  a  b\tc\n", {}), ["a", "b", "c"])
        self.assertEqual(expand_args("", {}), [])
        self.assertEqual(expand_args("   ", {}), [])

    def test_quotes_and_concatenation(self):
        self.assertEqual(expand_args("'a b' \"c d\"", {}), ["a b", "c d"])
        self.assertEqual(expand_args("a\"b\"'c'", {}), ["abc"])
        self.assertEqual(expand_args("\"\" ''", {}), ["", ""])

    def test_escapes(self):
        self.assertEqual(expand_args(r"a\ b", {}), ["a b"])
        self.assertEqual(expand_args(r"'a\b'", {}), [r"a\b"])
        self.assertEqual(expand_args(r'"a\"b\\c\$d\q"', {}), ['a"b\\c$d\\q'])
        self.assertEqual(expand_args(r"\$HOME \'x\'", {"HOME": "/h"}), ["$HOME", "'x'"])

    def test_variable_expansion(self):
        env = {"FOO": "bar", "_X": "1"}
        self.assertEqual(expand_args("$FOO ${FOO}x $MISSING y", env), ["bar", "barx", "", "y"])
        self.assertEqual(expand_args('"$FOO ${_X}"', env), ["bar 1"])
        self.assertEqual(expand_args("'$FOO'", env), ["$FOO"])
        self.assertEqual(expand_args("a$FOO'b'", env), ["abarb"])
        self.assertEqual(expand_args(r'"\$FOO"', env), ["$FOO"])

    def test_literal_dollar(self):
        self.assertEqual(expand_args("$", {}), ["$"])
        self.assertEqual(expand_args("$1", {}), ["$1"])
        self.assertEqual(expand_args("a$", {}), ["a$"])
        self.assertEqual(expand_args("$ bad", {}), ["$", "bad"])

    def test_errors(self):
        for line in ["'abc", '"abc', "abc\\", "${FOO", "${}", "${1A}", '"${x"', "${A-B}"]:
            with self.subTest(line=line):
                with self.assertRaises(ValueError):
                    expand_args(line, {"FOO": "x"})


if __name__ == "__main__":
    unittest.main()
