-- WS4 E0b: where each task was analysed, web or IDE, from how the caller signed in (a personal
-- API token is the IDE). A code only, never text. Numbered 014 as reserved by 015 and 017; the
-- migration runner also applies a missing lower number on a database that already has 015 to 017.
-- Earlier rows were made in the web app or before the extension existed, so 'web' is right.
-- What the user did with the Prompt Coach (coach_uses) is not here: the Coach is optional and
-- creates its own table at startup (prompt_coach.py), so removing it leaves the core intact.
ALTER TABLE analyses
    ADD COLUMN surface TEXT NOT NULL DEFAULT 'web' CHECK (surface IN ('web','ide'));
