-- I2: anonymous operational accounting, independent of optional modules.
-- No user/session identity, prompt, answer, credential or provider response body.
CREATE TABLE llm_calls (
    id TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    operation TEXT NOT NULL CHECK (operation IN ('structured','completion','stream')),
    status TEXT NOT NULL CHECK (status IN ('queued','running','succeeded','failed','cancelled','rejected')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    finished_at TIMESTAMPTZ,
    wait_ms INTEGER,
    duration_ms INTEGER,
    input_tokens BIGINT CHECK (input_tokens >= 0),
    output_tokens BIGINT CHECK (output_tokens >= 0),
    total_tokens BIGINT CHECK (total_tokens >= 0),
    usage_status TEXT NOT NULL DEFAULT 'missing' CHECK (usage_status IN ('reported','partial','missing')),
    error_code TEXT
);
CREATE INDEX llm_calls_created ON llm_calls(created_at);
