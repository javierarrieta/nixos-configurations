---
name: adversarial-review
description: >-
  Adversarial code review of current changes with specialist reviewers and a
  refutation pass. One-shot is the default; pass --loop for up to 7 rounds.
  Invoke with /code-review:adversarial-review or
  /code-review:adversarial-review --loop.
---

# Adversarial Code Review

Review the **current uncommitted changes** with multiple specialized lenses, then
adversarially refute findings to filter false positives.

## Modes

- `/code-review:adversarial-review`: perform one review and refutation pass.
- `/code-review:adversarial-review --loop`: repeat review passes for up to **7 rounds**, stopping early when no issues remain.

## Quick Start

1. **Establish the complete diff**: Run `git diff HEAD` for staged and unstaged tracked changes. Also run `git ls-files --others --exclude-standard` and read every listed untracked file so new files are included.
2. **Spawn reviewers in batches**: Use at most two concurrent subagents and at most four living subagents total. Collect findings before starting the next batch.
3. **Refutation pass**: Have reviewers challenge each other's findings.
4. **Report**: Synthesize only the surviving, risk-scored issues.

## Loop behavior

Without `--loop`, perform one review/refutation pass and report the result.

With `--loop`, repeat complete review/refutation passes for up to **7 rounds**. Stop early when a round reports **no issues found**, and stop immediately on user interruption. Do not start a round beyond the limit.

## Review Lenses

Use these lenses in batches that respect the delegation limits:

| Lens | Focus | Agent |
|------|-------|-------|
| Intent | Does the change match the stated goal? | `code-review:intent-reviewer` |
| Correctness | Bugs, edge cases, logic errors | `code-review:correctness-reviewer` |
| Security | OWASP, injection, auth issues | `code-review:security-reviewer` |
| Conventions | Project style, patterns, standards | `code-review:convention-reviewer` |
| Blast Radius | Production impact, downstream effects | `code-review:blast-radius-reviewer` |
| Complexity | Over-engineering, unnecessary code | `code-review:complexity-reviewer` |

## Refutation Pass

After initial findings, spawn `code-review:refutation-reviewer` with all candidate findings:

- Each finding must survive adversarial challenge.
- Drop false positives and duplicates.

## Output Format

```
Adversarial review — <N> files

BLOCK (n)
  • <file:line> — <claim>
    Severity: <high|medium|low> · Confidence: <high|medium|low>

CONSIDER (n)
  • <file:line> — <suggestion>

Verdict: <"No blocking issues" | "<n> blocking issues">
```

## Usage

Invoke `/code-review:adversarial-review` for one shot, or
`/code-review:adversarial-review --loop` for iterative review.
