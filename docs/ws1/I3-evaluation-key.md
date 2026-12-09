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

## Manual validation (G2)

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
  fix; revalidate the Windows path after that dependency is integrated.
  Linux CI at `86a0a71` passed the full backend suite and core coverage gate:
  [backend job](https://github.com/FranciscoNunessss/Project-Software-Team2/actions/runs/46705339627/job/142849800976).
  All 12 checks passed; 2 deploy checks were skipped.
- Developer manual negative case at `fd27830`: `check_llm.py --provider groq` printed
  `NOT RUN: EVAL_GROQ_API_KEY is not set: evaluations never use the production key`;
  exit code 3. Reported in this chat; exact execution time not supplied.
- Developer positive G2 at `86a0a71`, Windows PowerShell, local `check_llm.py --provider groq`:
  semantic mode, Groq, `openai/gpt-oss-20b`, latency 2432 ms, 2249 input tokens,
  1095 output tokens, 3344 total tokens, exit 0. Exact execution time not supplied.
- Developer explicitly confirmed the key belongs to a separate evaluation account/organization
  and that this test's usage appeared there. Repository secret name `EVAL_GROQ_API_KEY`
  was confirmed by the developer's screenshot; its value was never inspected by the agent.
- Positive G2 accepted from the supplied result and account confirmation. The first real
  evaluation workflow run remains an operational follow-up; a green quality-eval check
  alone is not proof of a real model run. Independent G3 approval/merge remain required.

## Approved quota follow-up, 1 December 2026

The quality-eval job at `7d0ae23` actually used the evaluation key: celsius and laptops
completed, then sql-top10, django-leak and clinical received provider_rate_limit. Three
of five attempted analyses failed and the unchanged gate returned NOT RUN / exit 3.
This invalidates any earlier assumption that passing contract tests meant the real
quality workflow was ready. It is not a key-isolation failure or a measured quality pass.

Francisco Nunes approved this G1 extension in the chat; Architecture Owner informed on
the card. The runner now retries quota errors only, at most twice, waiting 65 seconds
before each retry. Reports preserve safe attempt timings/codes and total quota wait.
Valid answers and other failure types are not resampled. Persistent quota failure still
fails; baseline, prompts, model, rubric and acceptance thresholds are unchanged.

The quality workflow uses a 65-second pause between analyses and the same concurrency
group as the measurement workflow, both of which use the evaluation key. Running jobs
are not cancelled by a newer run. Manual full evaluation gets up to 120 minutes; PR
subset runs retain the 30-minute bound. Daily exhaustion, requests larger than the token
limit and activity outside these workflows can still fail: bounded waits do not promise
that quota always becomes available. Manual clients must coordinate use of the account.

CLI overrides: `--rate-limit-retries` accepts 0, 1 or 2 (default 2);
`--rate-limit-wait` is finite, positive and at most 300 seconds (default 65).
A malformed answer (`invalid_provider_output`) is asked again once, with no wait, because
it measured nothing; a second malformed answer stays a failure, and a valid answer is never
asked again. The report fields `quota_attempts` and `quota_wait_seconds` distinguish provider work
from quota waiting. No secret value, task text or raw provider error is added.

Validation: the agent's initial selection passed 59 tests. Developer ran the then-current
`backend/tests/test_eval_harness.py`: 32 passed in 1.06 seconds, exit 0. No provider calls
or real waits occurred in that check. The additional shared-workflow-group contract test
is validated separately. Real CI evaluation of the delivered commit remains pending.
