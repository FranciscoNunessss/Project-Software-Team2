# I3: separate Groq evaluation quota

Card: [I3 · Chave separada para avaliações](https://app.clickup.com/t/1an3cktdf7b).
G1: Francisco Nunes approved the plan in the development chat, 1 December 2026.
Architecture Owner notified on the card. No prompts, rubric, models, catalogue,
stored data or migrations change.

## Configuration

The owner creates a key in the separate evaluation Groq account and configures the
repository Actions secret `EVAL_GROQ_API_KEY` and the same process environment variable
in the evaluation environment. Never paste the value into chat, reports or logs.
The agent does not configure or inspect secret values. Account/quota separation must
be confirmed by the owner; a variable name alone does not prove separation.

Groq evaluation clients require this process variable. Missing or blank means
`NOT RUN`, exit 3, before a provider client is created. Production `ADAPTAI_GROQ_API_KEY`
and `.env` are never fallbacks. Groq evaluation configuration ignores `.env`; model and
timeout overrides can still be supplied through CLI/process configuration.

Covered runners: quality and dispute evaluations, model measurements, calibration,
Educator evaluation, and `check_llm`, `check_chat`, `check_coaching`, `check_prompt_coach`.
Remote `check_chat --provider groq --url ...` is refused: a client cannot guarantee the
remote server's credential. Other providers retain their existing key conventions.
The multi-provider measurement runner requires the evaluation key, even when other
providers are configured, so missing Groq evaluation configuration cannot go unnoticed.

`quality-eval.yml` already uses the evaluation secret. `measure-models.yml` now uses it
too; its existing data-branch trigger is unchanged. No production service configuration
or CI secret is changed by this PR. Historical `docs/analysis-accuracy/run.py` is not a
supported runner; use `scripts/run_quality_eval.py` instead.

## Manual validation (G2, pending)

From this worktree run `uv run python -m pytest -q backend/tests/test_eval_settings.py`.
These tests use synthetic credentials and make no provider calls. Record pass/fail.
Then the owner configures the actual evaluation variable privately and runs:

```powershell
uv run python scripts/check_llm.py --provider groq
$LASTEXITCODE
```

Record environment, commit, model, date, exit code and sanitized result (no key).
Confirm privately that usage accrued to the evaluation account. Also confirm the
Actions secret is configured; the first real workflow run must be recorded separately.
Do not claim I3 complete until those owner checks and G2 results exist. A failed provider
request is not a successful evaluation. No real measurements have been run by the agent.

## Rollback and limits

Revert the PR to undo code changes. Do not work around a missing evaluation key with
a production key. This isolation does not add queueing/token accounting (I2), activate
rubric-2.2, or run final project measurements.

## Validation record, 1 December 2026

- Ruff lint and format: passed. Frontend frozen install and build: passed.
- Playwright with fake models: 66 passed (2.3 minutes).
- Initial compatibility selection: 53 passed; final dedicated isolation suite: 16 passed,
  also passing with coverage enabled. No real provider requests in these tests.
- Full backend run: interrupted after failures around 40%; not a passing full check.
  Targeted diagnosis: `test_postgres.py` had 4 passes then a Windows `WinError 32`
  on cleanup of `source.sqlite3` in `sqlite_snapshot`. Those migration/test files are
  unchanged from develop. PR #96 already contains the corresponding connection-closing
  fix; revalidate after that dependency is integrated. Core coverage gate remains pending.
- Developer manual negative case at `fd27830`: `check_llm.py --provider groq` printed
  `NOT RUN: EVAL_GROQ_API_KEY is not set: evaluations never use the production key`;
  exit code 3. Reported in this chat; exact execution time not supplied.
- Real evaluation-account smoke, account usage confirmation, Actions secret presence and
  real workflow run: pending. The negative case is not complete G2 acceptance.
