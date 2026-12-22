from .discounts import apply_code


class Cart:
    def __init__(self):
        self._lines = []
        self._discount_cents = 0

    def add_item(self, sku, quantity, unit_price_cents):
        self._lines.append([sku, quantity, unit_price_cents])

    def remove_item(self, sku):
        self._lines = [line for line in self._lines if line[0] != sku]

    def items(self):
        return [tuple(line) for line in self._lines]

    def subtotal_cents(self):
        return sum(qty * price for _, qty, price in self._lines)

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
