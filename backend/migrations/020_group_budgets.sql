-- WS3 T6: a group's monthly budget, set by a manager or an admin. Numbers only, never text.
-- The spend is not stored: it is read from the usage source each time, like the dashboard.
-- Numbered 020 because 019 is taken by the T2 branch (019_llm_call_owners.sql) and by I7.
CREATE TABLE group_budgets (
    group_id TEXT PRIMARY KEY REFERENCES team_groups(id) ON DELETE CASCADE,
    cost_limit_eur NUMERIC(12, 2) CHECK (cost_limit_eur > 0),
    token_limit BIGINT CHECK (token_limit > 0),
    warn_percent SMALLINT NOT NULL DEFAULT 80 CHECK (warn_percent BETWEEN 1 AND 100),
    CHECK (cost_limit_eur IS NOT NULL OR token_limit IS NOT NULL)
);
