import unittest

from solution import apply_unified_diff


class TestUnifiedDiff(unittest.TestCase):
    def test_simple_replace(self):
        original = "a\nb\nc\n"
        patch = "--- a\n+++ b\n@@ -1,3 +1,3 @@\n a\n-b\n+B\n c\n"
        self.assertEqual(apply_unified_diff(original, patch), "a\nB\nc\n")

    def test_add_at_start_and_end_with_offsets(self):
        original = "a\nb\nc\n"
        patch = (
            "@@ -0,0 +1,2 @@\n"
            "+zero\n"
            "+one\n"
            "@@ -1,3 +3,4 @@\n"
            " a\n"
            " b\n"
            "+mid\n"
            " c\n"
            "@@ -3,0 +6,1 @@\n"
            "+tail\n"
        )
        self.assertEqual(
            apply_unified_diff(original, patch),
            "zero\none\na\nb\nmid\nc\ntail\n",
        )

    def test_multiple_hunks_with_deletions(self):
        original = "\n".join(str(i) for i in range(1, 11)) + "\n"
        patch = (
            "@@ -2,3 +2,2 @@\n"
            " 2\n"
            "-3\n"
            " 4\n"
            "@@ -7,4 +6,3 @@\n"
            " 7\n"
            "-8\n"
            " 9\n"
            " 10\n"
        )
        expected = "\n".join(["1", "2", "4", "5", "6", "7", "9", "10"]) + "\n"
        self.assertEqual(apply_unified_diff(original, patch), expected)

    def test_no_trailing_newline_preserved(self):
        original = "x\ny"
        patch = "@@ -1,2 +1,2 @@\n x\n-y\n+Y\n"
        self.assertEqual(apply_unified_diff(original, patch), "x\nY")

    def test_empty_patch_and_preamble_only(self):
        self.assertEqual(apply_unified_diff("a\nb\n", ""), "a\nb\n")
        self.assertEqual(apply_unified_diff("a\nb\n", "--- a\n+++ b\n"), "a\nb\n")

    def test_single_line_header_default_count(self):
        original = "a\nb\n"
        patch = "@@ -2 +2 @@\n-b\n+B\n"
        self.assertEqual(apply_unified_diff(original, patch), "a\nB\n")

    def test_insert_into_empty_and_delete_all(self):
        self.assertEqual(apply_unified_diff("", "@@ -0,0 +1,2 @@\n+x\n+y\n"), "x\ny")
        self.assertEqual(apply_unified_diff("a\nb\n", "@@ -1,2 +0,0 @@\n-a\n-b\n"), "")
        self.assertEqual(
            apply_unified_diff("a\nb\n", "@@ -1,2 +1,2 @@\n a\n b\n"),
            "a\nb\n",
        )
        self.assertEqual(
            apply_unified_diff("a\n", "@@ -1,1 +1,1 @@ some heading\n-a\n+b\n"),
            "b\n",
        )

    def test_errors(self):
        original = "a\nb\nc\n"
        bad_patches = [
            "@@ -1,2 +1,2 @@\n-a\n-c\n+b\n",
            "@@ -1,2 +1,2 @@\n-a\n+X\n",          # count mismatch
            "@@ -1,1 +1,1 @@\n-x\n+y\n",          # context mismatch
            "@@ -9,1 +9,1 @@\n-c\n+z\n",          # out of range
            "@@ -1,1 +1,1 @@\n!a\n",              # bad prefix
            "@@ -1,x +1,1 @@\n-a\n+b\n",          # bad header
            "@@ -1,1 +1,1 @@\n\n",                # empty body line
            "@@ -1,1 +1,1 @@\n a\n\\ No newline at end of file\n",  # bad marker line
        ]
        for patch in bad_patches:
            with self.subTest(patch=patch):
                with self.assertRaises(ValueError):
                    apply_unified_diff(original, patch)


if __name__ == "__main__":
    unittest.main()
