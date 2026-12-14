-- The quick automatic test run before a free model's full evaluation: provisional levels and
-- how the judge did. No prompts, answers or user text.
ALTER TABLE model_evaluations ADD COLUMN quick_json TEXT;
