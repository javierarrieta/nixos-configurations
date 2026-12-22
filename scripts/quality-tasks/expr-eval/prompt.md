Implement `evaluate(expr)` in `solution.py`, an integer/float arithmetic
expression evaluator.

Grammar and semantics:
- Binary operators and precedence, lowest to highest: `+`/`-`; `*`/`/`/`%`;
  `^`. All binary operators are left-associative except `^`, which is
  right-associative (`2^3^2` is `2^(3^2)` = 512).
- Unary `+`/`-` bind looser than `^`, so `-2^2` is `-(2^2)` = `-4`;
  `(-2)^2` is `4`.
- Parentheses group expressions. Integer literals are decimal digits only.
- Whitespace may appear between tokens. `/` is true (float) division; `%` is
  Python's modulo; `^` requires a non-negative integer exponent (base may be
  int or float).
- Raise `ValueError` for: empty/whitespace input, an unknown character, a
  missing operand, unmatched parentheses, trailing tokens, division or modulo
  by zero, or an invalid exponent (negative or non-integer).

Examples: `evaluate("1 + 2 * 3") == 7`, `evaluate("7 / 2") == 3.5`,
`evaluate("2 ^ 3 ^ 2") == 512`.

Do not change the function signature. Hidden tests will import `solution.py`.
