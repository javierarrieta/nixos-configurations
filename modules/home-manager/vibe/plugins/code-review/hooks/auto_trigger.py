#!/usr/bin/env python3
"""
Auto-trigger hook for code review.

Monitors user prompts and suggests running adversarial review when:
- User says "implement the plan/spec"
- User says "review before commit"
- User asks to "check my changes"
"""

import json
import re
import sys

# Trigger patterns (ported from pi-review-loop)
TRIGGER_PATTERNS = [
    r"\bimplement\s+(the\s+)?plan\b",
    r"\bimplement\s+(the\s+)?spec\b",
    r"\breview\s+before\s+commit\b",
    r"\bcheck\s+my\s+changes\b",
    r"\badversarial\s+review\b",
    r"\bwhat\s+could\s+go\s+wrong\b",
]

EXIT_PATTERNS = [
    r"no\s+(issues|bugs)\s+found",
    r"looks\s+good",
    r"all\s+good",
]


def should_trigger(prompt: str) -> bool:
    """Check if the prompt matches any trigger pattern."""
    prompt_lower = prompt.lower()
    for pattern in TRIGGER_PATTERNS:
        if re.search(pattern, prompt_lower, re.IGNORECASE):
            return True
    return False


def main():
    # Read hook input from stdin
    try:
        data = json.load(sys.stdin)
    except:
        sys.exit(0)

    # Extract the prompt/text
    prompt = data.get("prompt", "") or data.get("text", "")
    tool_name = data.get("tool", "")

    # Only check agent prompts, not tool calls
    if tool_name and tool_name != "agent":
        sys.exit(0)

    if should_trigger(prompt):
        # Output a suggestion (non-blocking)
        suggestion = {
            "decision": "suggest",
            "message": "Detected review trigger. Consider running /adversarial-review to check your changes.",
            "metadata": {
                "plugin": "code-review",
                "skill": "adversarial-review",
            },
        }
        print(json.dumps(suggestion))

    sys.exit(0)


if __name__ == "__main__":
    main()
