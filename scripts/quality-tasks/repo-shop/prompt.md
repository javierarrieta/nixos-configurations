Fix and extend the `shop` package in this repository. Read the existing modules
before editing; hidden tests cover both existing behaviour (regressions) and
the new requirements below.

`shop.money.parse_cents(text)`:
- Parse a non-negative decimal price with at most two decimal places into an
  exact integer number of cents (e.g. `"19.99"` -> `1999`, `"12"` -> `1200`,
  `"0.5"` -> `50`).
- Raise `ValueError` for empty/whitespace input, negative values, more than two
  decimal places, or non-numeric text. Do not use float arithmetic.

`shop.discounts.apply_code(total_cents, code)`:
- Return the new total after applying one discount code to `total_cents`.
- `percent:N` with integer `0 <= N <= 100` removes `N` percent of the current
  total, rounded half-up to the nearest cent.
- `fixed:C` with integer `C >= 0` removes up to `C` cents, never below 0.
- Any other code or malformed arguments raise `ValueError`.
- Results are never negative.

`shop.cart.Cart`:
- `add_item(sku, quantity, unit_price_cents)`: validate `quantity > 0` and
  `unit_price_cents >= 0` (integers), else `ValueError`. Adding an existing
  `sku` increases its quantity and sets its unit price to the new value.
  Adding an item clears any applied discounts.
- `remove_item(sku)`: remove the line if present (missing sku is a no-op).
  Removing an item clears any applied discounts.
- `items()`: return a list of `(sku, quantity, unit_price_cents)` sorted by
  `sku`.
- `subtotal_cents()`: sum of `quantity * unit_price_cents` over lines.
- `apply_discounts(codes)`: apply the codes in order to a running total
  starting at the subtotal, using `shop.discounts.apply_code`. The resulting
  discount (`subtotal - final total`) is stored so `total_cents()` reflects it.
  Calling it replaces any previous discount. The call must be atomic: if any
  code is invalid, raise `ValueError` and leave the previous discount state
  unchanged. Accept any iterable of strings.
- `discount_cents` property: current applied discount in cents (0 initially).
- `total_cents()`: `subtotal_cents() - discount_cents`.
