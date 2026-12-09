-- Quick model check: a signed-in user tries one of their models on a few fixed tasks and judges
-- each answer. Task ids and verdicts only: neither the prompts' answers nor any text of the user
-- is stored. Rows go away with the user (account deletion) or when the user deletes the check.
CREATE TABLE model_checks (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    configuration_id TEXT NOT NULL,
    seed INTEGER NOT NULL,
    items_json TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    sequence_id BIGINT GENERATED ALWAYS AS IDENTITY
);
CREATE INDEX model_checks_user ON model_checks(user_id, provider, model);
