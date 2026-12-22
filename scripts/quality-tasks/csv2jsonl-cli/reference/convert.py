import csv
import json


def main(argv):
    if len(argv) != 2:
        print("usage: convert.py INPUT.csv OUTPUT.jsonl", file=__import__("sys").stderr)
        return 2
    in_path, out_path = argv
    import os

    if not os.path.exists(in_path):
        print(f"input file not found: {in_path}", file=__import__("sys").stderr)
        return 2
    with open(in_path, newline="", encoding="utf-8") as fh_in:
        reader = csv.reader(fh_in)
        try:
            header = next(reader)
        except StopIteration:
            header = []
        rows = []
        for row in reader:
            if not row or all(cell == "" for cell in row):
                continue
            obj = {name: (row[i] if i < len(row) else "") for i, name in enumerate(header)}
            rows.append(obj)
    with open(out_path, "w", encoding="utf-8") as fh_out:
        for obj in rows:
            fh_out.write(json.dumps(obj, ensure_ascii=False) + "\n")
    return 0


if __name__ == "__main__":
    import sys

    raise SystemExit(main(sys.argv[1:]))
