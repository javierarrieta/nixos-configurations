class Ledger:
    def __init__(self, allow_negative=False, initial_balances=None):
        self.allow_negative = allow_negative
        self._balances = {account: int(balance) for account, balance in (initial_balances or {}).items()}
        self._posted = {}

    def post(self, tx_id, entries):
        entries = [(account, int(delta)) for account, delta in entries]
        if tx_id in self._posted:
            if self._posted[tx_id] == entries:
                return False
            raise ValueError(f"conflict: transaction id {tx_id!r} already posted")
        if sum(delta for _, delta in entries) != 0:
            raise ValueError("unbalanced transaction")
        new_balances = dict(self._balances)
        for account, delta in entries:
            new_balances[account] = new_balances.get(account, 0) + delta
        if not self.allow_negative and any(balance < 0 for balance in new_balances.values()):
            raise ValueError("negative balance")
        self._balances = new_balances
        self._posted[tx_id] = entries
        return True

    def balance(self, account):
        return self._balances.get(account, 0)

    def posted_ids(self):
        return sorted(self._posted)
