import unittest

from solution import parse_ini


class TestParseIni(unittest.TestCase):
    def test_basic_sections_comments(self):
        text = """
        # comment
        ; other comment
        [server]
        host = example.com
        port=8080   ; not a comment, kept

        [db]
        url = postgres://host/db?x=1
        """
        out = parse_ini(text)
        self.assertEqual(
            out,
            {
                "server": {"host": "example.com", "port": "8080   ; not a comment, kept"},
                "db": {"url": "postgres://host/db?x=1"},
            },
        )

    def test_spacing_and_comments_inside_sections(self):
        text = "[ spaced name ]\n  key name  =  value  \n  # indented comment\n\t;k2=v\n"
        self.assertEqual(parse_ini(text), {"spaced name": {"key name": "value"}})

    def test_same_key_allowed_in_different_sections(self):
        text = "[a]\nx=1\n[b]\nx=2\n"
        self.assertEqual(parse_ini(text), {"a": {"x": "1"}, "b": {"x": "2"}})

    def test_duplicate_section_merges(self):
        text = "[a]\nx=1\n[a]\ny=2\n"
        self.assertEqual(parse_ini(text), {"a": {"x": "1", "y": "2"}})

    def test_quoted_values(self):
        text = '[s]\nmsg = "line1\\nline2\\t\\"q\\" \\\\"\nempty = ""\n'
        out = parse_ini(text)
        self.assertEqual(out["s"]["msg"], 'line1\nline2\t"q" \\')
        self.assertEqual(out["s"]["empty"], "")

    def test_errors(self):
        cases = [
            "key=value\n",
            "[s]\nnoequals\n",
            "[s]\n=value\n",
            "[s]\nx=1\nx=2\n",
            "[s\nx=1\n",
            "[]\nx=1\n",
            '[s]\nx="unterminated\n',
            '[s]\nx="bad\\qescape"\n',
            '[s]\nx="ok" trailing\n',
            '[s]\nx="" trailing\n',
            '[s]\nx="a\\"\n',
            '[a]\n[b]x=1\n',
        ]
        for text in cases:
            with self.subTest(text=text):
                with self.assertRaises(ValueError):
                    parse_ini(text)


if __name__ == "__main__":
    unittest.main()
