-- One row per Idempotency-Key: the proof that a request ran, and the response
-- we sent, so a retry gets the same answer instead of moving money again.
--
-- The row is inserted, the money moves, and the response is stored, all in one
-- database transaction. There is therefore no "in_progress" row visible to
-- anyone else: a concurrent request waits on the unique key until the first
-- transaction commits and then replays its response.

CREATE TABLE idempotency_keys (
    key           text        PRIMARY KEY CHECK (length(key) BETWEEN 1 AND 255),
    -- SHA-256 of the method, the path and the canonical request body
    fingerprint   bytea       NOT NULL,
    status        text        NOT NULL DEFAULT 'in_progress'
                              CHECK (status IN ('in_progress', 'completed')),
    -- the response we sent, replayed byte for byte
    response_code integer,
    response_body bytea,
    created_at    timestamptz NOT NULL DEFAULT now(),
    completed_at  timestamptz,
    -- a completed key always has its response, and only a completed key does
    CONSTRAINT idempotency_keys_response_check
        CHECK ((status = 'completed') = (response_code IS NOT NULL AND response_body IS NOT NULL))
);
