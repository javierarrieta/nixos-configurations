import unittest

from solution import shortest_path


class TestShortestPath(unittest.TestCase):
    def test_basic_and_unreachable(self):
        edges = [("a", "b", 1), ("b", "c", 2), ("a", "c", 10)]
        self.assertEqual(shortest_path(edges, "a", "c"), (3, ["a", "b", "c"]))
        self.assertEqual(shortest_path(edges, "c", "a"), (None, []))
        self.assertEqual(shortest_path(edges, "a", "a"), (0, ["a"]))

    def test_negative_edge_without_cycle(self):
        edges = [("a", "b", 4), ("a", "c", 1), ("c", "b", -3), ("b", "d", 2)]
        self.assertEqual(shortest_path(edges, "a", "d"), (0, ["a", "c", "b", "d"]))

    def test_lexicographic_tie_break(self):
        # both a-b-d and a-c-d cost 2; a-b-d is lexicographically smaller
        edges = [("a", "b", 1), ("b", "d", 1), ("a", "c", 1), ("c", "d", 1)]
        self.assertEqual(shortest_path(edges, "a", "d"), (2, ["a", "b", "d"]))

    def test_parallel_edges(self):
        edges = [("a", "b", 5), ("a", "b", 2), ("b", "c", 1)]
        self.assertEqual(shortest_path(edges, "a", "c"), (3, ["a", "b", "c"]))

    def test_negative_cycle_reachable(self):
        edges = [("a", "b", 1), ("b", "c", -2), ("c", "b", -2), ("c", "d", 5)]
        with self.assertRaises(ValueError) as ctx:
            shortest_path(edges, "a", "d")
        self.assertIn("negative cycle", str(ctx.exception))

    def test_negative_cycle_unreachable_is_ignored(self):
        edges = [("a", "b", 1), ("x", "y", -2), ("y", "x", -2)]
        self.assertEqual(shortest_path(edges, "a", "b"), (1, ["a", "b"]))

    def test_negative_cycle_raises_even_if_end_unreachable(self):
        edges = [("a", "b", 1), ("b", "c", -2), ("c", "b", -2)]
        with self.assertRaises(ValueError) as ctx:
            shortest_path(edges, "a", "z")
        self.assertIn("negative cycle", str(ctx.exception))

    def test_start_absent_and_longer_tie_break(self):
        self.assertEqual(shortest_path([], "a", "b"), (None, []))
        edges = [
            ("a", "b", 1), ("b", "c", 1), ("c", "f", 1),
            ("a", "c", 2), ("c", "e", 1), ("e", "f", 0),
            ("a", "d", 3), ("d", "f", 1),
        ]
        # all paths cost 3; lexicographic compares next nodes: b < c < d,
        # then at c the smaller next node is e < f, giving a-b-c-e-f
        self.assertEqual(shortest_path(edges, "a", "f"), (3, ["a", "b", "c", "e", "f"]))

    def test_larger_graph(self):
        edges = []
        for i in range(50):
            edges.append((f"n{i}", f"n{i + 1}", 1))
        for i in range(49):
            edges.append((f"n{i}", f"n{i + 2}", 3))
        expected_path = [f"n{i}" for i in range(51)]
        self.assertEqual(shortest_path(edges, "n0", "n50"), (50, expected_path))


if __name__ == "__main__":
    unittest.main()
