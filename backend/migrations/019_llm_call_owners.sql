-- WS3 T2 (contract C1): who made each model call, so a group's tokens and cost come from the
-- I2 ledger (018) instead of the synthetic source. Kept apart from llm_calls, which stays
-- anonymous: removing this table leaves the ledger intact. Ids and codes only, never text.
-- A row goes away with the user (account deletion) or with the call; clearing the history
-- deletes the user's rows too. Calls made outside a signed-in request (scheduled jobs,
-- evaluations run from scripts) have no owner and count for no group.
CREATE TABLE llm_call_owners (
    call_id TEXT PRIMARY KEY REFERENCES llm_calls(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    surface TEXT NOT NULL CHECK (surface IN ('web','ide')),
    feature TEXT NOT NULL CHECK (
        feature IN ('analysis','coach','educator','chat','dispute','evaluation','other')
    )
);
CREATE INDEX llm_call_owners_user ON llm_call_owners(user_id);
