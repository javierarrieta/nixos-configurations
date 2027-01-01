---
name: adversarial-review
description: >-
  Adversarial code review of current changes. Spawns parallel specialist reviewers
  (intent, correctness, security, conventions, blast-radius, complexity), then runs
  a refutation pass to filter false positives. Invoke with /adversarial-review or
  when asked to "review before commit".
---

# Adversarial Code Review

Review the **current uncommitted changes** with multiple specialized lenses, then
adversarially refute findings to filter false positives.

## Quick Start

When invoked, follow this workflow:

1. **Establish the diff**: Run `git diff HEAD` to see staged + unstaged changes
2. **Spawn reviewers**: Launch parallel subagents for each review lens
3. **Refutation pass**: Have reviewers challenge each other's findings
4. **Report**: Synthesize only the surviving, risk-scored issues

## Review Lenses

Spawn these subagents in parallel:

| Lens | Focus | Agent |
|------|-------|-------|
| Intent | Does the change match the stated goal? | `code-review:intent-reviewer` |
| Correctness | Bugs, edge cases, logic errors | `code-review:correctness-reviewer` |
| Security | OWASP, injection, auth issues | `code-review:security-reviewer` |
| Conventions | Project style, patterns, standards | `code-review:convention-reviewer` |
| Blast Radius | Production impact, downstream effects | `code-review:blast-radius-reviewer` |
| Complexity | Over-engineering, unnecessary code | `code-review:complexity-reviewer` |

## Refutation Pass

After initial findings, spawn a refutation reviewer to challenge each finding:

- Spawn `code-review:refutation-reviewer` with all candidate findings
- Each finding must survive adversarial challenge
- Drop false positives and duplicates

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

Invoke with `/adversarial-review` or ask to "review before commit".
