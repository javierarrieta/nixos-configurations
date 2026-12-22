#!/usr/bin/env python3
"""Probe how a halogen endpoint maps reasoning_effort values to thinking tokens.

Sends the same prompts at temperature 0 (greedy) for every level and reports
the reasoning/content byte lengths and SHA-256 prefixes. Two levels that return
the same hashes are the same server-side tier, not two different budgets.

Usage:
  python3 halogen-reasoning-probe.py --base-url http://192.168.0.29:8731 --model halogen-current
"""

import argparse
import hashlib
import json
import time
import urllib.request

PROMPTS = {
    "bat_and_ball": (
        "A bat and a ball cost $1.10 in total. The bat costs $1.00 more than the ball. "
        "How much does the ball cost? Give only the number."
    ),
    "three_switches": (
        "Three switches control three bulbs in another room. You can flip switches as you like, "
        "but you may enter the bulb room only once. How do you identify which switch controls which bulb? "
        "Answer in two sentences."
    ),
    "python_trace": (
        "What does the following Python 3 program print? Work through it carefully, "
        "then give the exact output on the last line.\n\n"
        "def make():\n"
        "    fs = []\n"
        "    for i in range(4):\n"
        "        fs.append(lambda: i * i)\n"
        "    return fs\n"
        "print([f() for f in make()])\n\n"
        "def gen():\n"
        "    x = []\n"
        "    for i in range(3):\n"
        "        x.append(i)\n"
        "        yield x\n"
        "g = list(gen())\n"
        "print(g)\n"
    ),
}

DEFAULT_LEVELS = [None, "off", "none", "minimal", "low", "medium", "high", "xhigh", "max"]


def call(base_url, model, level, prompt, max_tokens):
    body = {
        "model": model,
        "messages": [{"role": "user", "content": prompt}],
        "temperature": 0,
        "max_tokens": max_tokens,
        "stream": False,
    }
    if level is not None:
        body["reasoning_effort"] = level
    req = urllib.request.Request(
        f"{base_url.rstrip('/')}/v1/chat/completions",
        data=json.dumps(body).encode(),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    t0 = time.monotonic()
    with urllib.request.urlopen(req, timeout=600) as r:
        data = json.loads(r.read())
    msg = data["choices"][0]["message"]
    usage = data.get("usage", {})
    reasoning = msg.get("reasoning_content") or msg.get("reasoning") or ""
    content = msg.get("content") or ""
    return {
        "wall_s": round(time.monotonic() - t0, 2),
        "completion_tokens": usage.get("completion_tokens"),
        "reasoning_tokens_field": (
            usage.get("completion_tokens_details") or {}
        ).get("reasoning_tokens"),
        "reasoning_chars": len(reasoning),
        "content_chars": len(content),
        "reasoning_sha": hashlib.sha256(reasoning.encode()).hexdigest()[:10],
        "content_sha": hashlib.sha256(content.encode()).hexdigest()[:10],
        "finish": data["choices"][0].get("finish_reason"),
    }


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--base-url", default="http://192.168.0.29:8731")
    p.add_argument("--model", default="halogen-current")
    p.add_argument("--max-tokens", type=int, default=4096)
    p.add_argument("--levels", default=",".join("" if l is None else l for l in DEFAULT_LEVELS))
    p.add_argument("--prompts", default=",".join(PROMPTS))
    args = p.parse_args()

    levels = [l if l else None for l in args.levels.split(",")]
    for name in args.prompts.split(","):
        print(f"\n=== prompt: {name} ===")
        for level in levels:
            r = call(args.base_url, args.model, level, PROMPTS[name], args.max_tokens)
            print(
                f"{str(level):8s} wall={r['wall_s']:6.2f}s "
                f"completion={r['completion_tokens']} "
                f"reason_field={r['reasoning_tokens_field']} "
                f"reason_chars={r['reasoning_chars']} content_chars={r['content_chars']} "
                f"r_sha={r['reasoning_sha']} c_sha={r['content_sha']} finish={r['finish']}"
            )


if __name__ == "__main__":
    main()
