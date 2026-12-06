-- I7: time from provider admission to the first visible streamed text, per attempt.
-- NULL when no visible text arrived (non-stream call, Stop before text, failure, empty answer).
ALTER TABLE llm_calls ADD COLUMN first_output_ms INTEGER CHECK (first_output_ms >= 0);
