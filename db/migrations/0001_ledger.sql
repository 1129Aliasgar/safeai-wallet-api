-- The ledger.
--
-- Amounts are integer paise, never decimals. Balances are not stored: every
-- balance is derived from the entries, so the books can never disagree with
-- themselves.

CREATE TYPE account_kind AS ENUM ('wallet', 'system');
CREATE TYPE entry_direction AS ENUM ('debit', 'credit');

-- An account is either a customer wallet or an internal (system) account.
CREATE TABLE accounts (
    id         uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
    kind       account_kind NOT NULL,
    -- only system accounts are named; 'settlement' funds deposits
    name       text,
    created_at timestamptz  NOT NULL DEFAULT now(),
    CONSTRAINT accounts_name_check CHECK ((kind = 'system') = (name IS NOT NULL))
);

CREATE UNIQUE INDEX accounts_system_name_idx ON accounts (name) WHERE kind = 'system';

-- The journal: one row per movement of money.
CREATE TABLE transactions (
    id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    description text        NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now()
);

-- One side of a transaction: money debited from, or credited to, an account.
CREATE TABLE entries (
    id             bigint          GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    transaction_id uuid            NOT NULL REFERENCES transactions (id),
    account_id     uuid            NOT NULL REFERENCES accounts (id),
    direction      entry_direction NOT NULL,
    amount         bigint          NOT NULL CHECK (amount > 0),
    created_at     timestamptz     NOT NULL DEFAULT now()
);

CREATE INDEX entries_transaction_id_idx ON entries (transaction_id);
CREATE INDEX entries_account_id_id_idx ON entries (account_id, id);

-- A transaction must have entries, and its debits must equal its credits.
-- Deferred, so it is checked once at COMMIT, when every entry exists.
CREATE FUNCTION check_transaction_balanced() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    tx_id uuid;
BEGIN
    IF TG_TABLE_NAME = 'transactions' THEN
        tx_id := NEW.id;
    ELSE
        tx_id := NEW.transaction_id;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM entries WHERE transaction_id = tx_id) THEN
        RAISE EXCEPTION 'transaction % has no entries', tx_id
            USING ERRCODE = 'check_violation';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM entries
        WHERE transaction_id = tx_id
        GROUP BY transaction_id
        HAVING sum(CASE direction WHEN 'debit' THEN amount ELSE -amount END) <> 0
    ) THEN
        RAISE EXCEPTION 'transaction % is not balanced', tx_id
            USING ERRCODE = 'check_violation';
    END IF;

    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER transactions_balanced
    AFTER INSERT ON transactions
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION check_transaction_balanced();

CREATE CONSTRAINT TRIGGER entries_balanced
    AFTER INSERT ON entries
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION check_transaction_balanced();

-- A wallet can never end a transaction with a negative balance. This is
-- defence in depth: the transfer protocol holds row locks and re-reads the
-- balance before posting, which is what actually serialises concurrent
-- transfers. The trigger catches a bug that bypasses the repository.
CREATE FUNCTION check_wallet_not_negative() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    wallet_kind account_kind;
    balance     bigint;
BEGIN
    SELECT kind INTO wallet_kind FROM accounts WHERE id = NEW.account_id;
    IF wallet_kind IS DISTINCT FROM 'wallet' THEN
        RETURN NULL;
    END IF;

    SELECT coalesce(sum(CASE direction WHEN 'credit' THEN amount ELSE -amount END), 0)
      INTO balance
      FROM entries
     WHERE account_id = NEW.account_id;

    IF balance < 0 THEN
        RAISE EXCEPTION 'wallet % would have a negative balance (%)', NEW.account_id, balance
            USING ERRCODE = 'check_violation';
    END IF;

    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER entries_wallet_not_negative
    AFTER INSERT ON entries
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION check_wallet_not_negative();

-- The ledger is append-only: a mistake is fixed with a reversing transaction.
CREATE FUNCTION forbid_ledger_changes() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION '% is append-only, post a reversing transaction instead', TG_TABLE_NAME
        USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER transactions_append_only
    BEFORE UPDATE OR DELETE ON transactions
    FOR EACH ROW EXECUTE FUNCTION forbid_ledger_changes();

CREATE TRIGGER entries_append_only
    BEFORE UPDATE OR DELETE ON entries
    FOR EACH ROW EXECUTE FUNCTION forbid_ledger_changes();

-- A wallet's balance is its credits minus its debits. A wallet with no entries
-- still appears, with a balance of 0.
CREATE VIEW account_balances AS
SELECT
    a.id AS account_id,
    a.kind,
    coalesce(sum(CASE e.direction WHEN 'credit' THEN e.amount ELSE -e.amount END), 0)::bigint AS balance
FROM accounts a
LEFT JOIN entries e ON e.account_id = a.id
GROUP BY a.id;

-- The one system account that deposits are funded from: the money we hold at
-- our bank. It carries a negative balance by design, and is never a wallet.
INSERT INTO accounts (kind, name) VALUES ('system', 'settlement');
