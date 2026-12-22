# Ledger contract

`Ledger(allow_negative=False, initial_balances=None)` tracks integer balances
by account name. `initial_balances`, if given, is a mapping of account name to
integer balance seeded at construction (it is copied, not mutated; its values
are taken as given).

- `post(tx_id, entries)` where `entries` is an iterable of `(account, delta)`
  integer pairs.
  - The transaction must balance: the sum of all `delta` values must be 0.
    Otherwise raise `ValueError` and change nothing.
  - Unless `allow_negative` is true, no account's resulting balance may be
    negative. Otherwise raise `ValueError` and change nothing.
  - Posting is atomic: either every entry is applied and the transaction id is
    recorded, or no balance and no transaction id changes.
  - Idempotent replay: if `tx_id` was already posted with the same entries in
    the same order, do nothing and return `False`.
  - Conflicting replay: if `tx_id` was already posted with different entries,
    raise `ValueError` whose message contains `"conflict"` and change nothing.
  - A new valid transaction is applied and returns `True`.
- `balance(account)` returns the account's integer balance (0 if unseen).
- `posted_ids()` returns the list of posted transaction ids sorted ascending.
