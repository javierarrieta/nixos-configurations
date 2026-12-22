class Ledger:
    def __init__(self, allow_negative=False, initial_balances=None):
        self.allow_negative = allow_negative
        self._balances = dict(initial_balances or {})
        self._posted = {}

    def post(self, tx_id, entries):
        for account, delta in entries:
            self._balances[account] = self.balance(account) + delta
            if not self.allow_negative and self._balances[account] < 0:
                raise ValueError("negative balance")
        self._posted[tx_id] = list(entries)
        return True

    def balance(self, account):
        return self._balances.get(account, 0)

    def posted_ids(self):
        return sorted(self._posted)
