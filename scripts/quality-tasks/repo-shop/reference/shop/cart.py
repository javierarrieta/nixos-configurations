from .discounts import apply_code


class Cart:
    def __init__(self):
        self._items = {}
        self._discount_cents = 0

    def add_item(self, sku, quantity, unit_price_cents):
        if not isinstance(quantity, int) or isinstance(quantity, bool) or quantity <= 0:
            raise ValueError("quantity must be a positive integer")
        if (
            not isinstance(unit_price_cents, int)
            or isinstance(unit_price_cents, bool)
            or unit_price_cents < 0
        ):
            raise ValueError("unit price must be a non-negative integer")
        if sku in self._items:
            existing_qty, _ = self._items[sku]
            self._items[sku] = (existing_qty + quantity, unit_price_cents)
        else:
            self._items[sku] = (quantity, unit_price_cents)
        self._discount_cents = 0

    def remove_item(self, sku):
        if sku in self._items:
            del self._items[sku]
        self._discount_cents = 0

    def items(self):
        return [(sku, qty, price) for sku, (qty, price) in sorted(self._items.items())]

    def subtotal_cents(self):
        return sum(qty * price for qty, price in self._items.values())

    def apply_discounts(self, codes):
        total = self.subtotal_cents()
        for code in codes:
            total = apply_code(total, code)
        self._discount_cents = self.subtotal_cents() - total

    @property
    def discount_cents(self):
        return self._discount_cents

    def total_cents(self):
        return self.subtotal_cents() - self._discount_cents
