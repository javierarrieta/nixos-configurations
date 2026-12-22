import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


class TestConvertCLI(unittest.TestCase):
    def run_cli(self, csv_text, create_input=True):
        tmp = Path(tempfile.mkdtemp())
        inp = tmp / "in.csv"
        out = tmp / "out.jsonl"
        if create_input:
            inp.write_text(csv_text, encoding="utf-8")
        proc = subprocess.run(
            [sys.executable, "convert.py", str(inp), str(out)],
            capture_output=True,
            text=True,
        )
        return proc, out

    def test_basic_and_quotes(self):
        csv_text = 'name,note,count\nwidget,"has, comma",3\n"multi\nline","",7\n'
        proc, out = self.run_cli(csv_text)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        lines = [json.loads(l) for l in out.read_text(encoding="utf-8").splitlines()]
        self.assertEqual(
            lines,
            [
                {"name": "widget", "note": "has, comma", "count": "3"},
                {"name": "multi\nline", "note": "", "count": "7"},
            ],
        )

    def test_values_stay_strings(self):
        csv_text = "id,value\n007,3.14\n"
        proc, out = self.run_cli(csv_text)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        obj = json.loads(out.read_text(encoding="utf-8"))
        self.assertEqual(obj, {"id": "007", "value": "3.14"})

    def test_unicode_and_crlf(self):
        csv_text = "name,city\r\nJosé,São Paulo\r\n"
        proc, out = self.run_cli(csv_text)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        obj = json.loads(out.read_text(encoding="utf-8"))
        self.assertEqual(obj, {"name": "José", "city": "São Paulo"})

    def test_blank_lines_skipped(self):
        csv_text = "a,b\n1,2\n,\n\n3,4\n"
        proc, out = self.run_cli(csv_text)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        lines = [json.loads(l) for l in out.read_text(encoding="utf-8").splitlines()]
        self.assertEqual(lines, [{"a": "1", "b": "2"}, {"a": "3", "b": "4"}])

    def test_header_only_empty_output(self):
        proc, out = self.run_cli("a,b\n")
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertTrue(out.exists())
        self.assertEqual(out.read_text(encoding="utf-8"), "")

    def test_missing_input(self):
        proc, out = self.run_cli("", create_input=False)
        self.assertEqual(proc.returncode, 2)
        self.assertNotEqual(proc.stderr.strip(), "")
        self.assertFalse(out.exists())

    def test_quoted_equals_and_comma(self):
        csv_text = 'k,v\nx,"a=b,c"\n'
        proc, out = self.run_cli(csv_text)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertEqual(json.loads(out.read_text(encoding="utf-8")), {"k": "x", "v": "a=b,c"})


if __name__ == "__main__":
    unittest.main()
