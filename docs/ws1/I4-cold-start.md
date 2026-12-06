# I4 · Acabar com os arranques lentos: faster start-up and the before/after measurement

Card: [I4 — Acabar com os arranques lentos](https://app.clickup.com/t/1an3cktdf4k).
Builds on the keep-alive probe of PR #111 (`I4-keep-alive.md`), which reduces how often the
free Render service goes idle. This change makes each remaining cold start shorter and adds
the tool for the before/after evidence that was still outstanding.

## Cause found

`backend/Dockerfile` installed dependencies with `uv sync` without bytecode compilation and
the runtime sets `PYTHONDONTWRITEBYTECODE=1`. The image therefore contained no `.pyc` files
and could never save any: **every cold start recompiled langchain, langgraph, FastAPI and the
application from source** before the first request could be answered.

Local measurement (2 December 2026, Windows, Python 3.12, develop `12775ca`, in-process
`import app.main`, 3 runs each, `PYTHONDONTWRITEBYTECODE=1` in both):

| Condition | Seconds |
|---|---|
| No bytecode available (current image) | 4.19, 4.08, 3.49 |
| Bytecode compiled in advance (this change) | 2.08, 2.14, 2.16 |

This is a developer-machine proxy, not a production measurement. Render Free has a far
smaller CPU share, so the absolute saving there is expected to be larger; the real number
comes from the procedure below.

## What changes

- `backend/Dockerfile`: `UV_COMPILE_BYTECODE=1` in the dependency stage, and
  `python -m compileall -q backend/app backend/migration_tools` in the runtime stage after
  the code is copied. The runtime still never writes bytecode. Image size grows by the
  compiled files; no dependency, setting, secret or hosting plan changes.
- `.github/workflows/ci.yml` (containers job): after the stack starts, runs
  `scripts/check_bytecode.py` inside the backend container and fails if the slow imports
  (`app.main`, `app.workflow`, `fastapi`, `langgraph.graph`, `langchain_core`, `psycopg`) have
  no precompiled bytecode. It only checks that the `.pyc` file exists, not that it matches the
  current source; that is enough here, because the image compiles the code it copies in the
  same build.
- `scripts/measure_cold_start.py`: manual before/after client (below).

## Before/after measurement (manual, operator only)

The tool times the first `GET /api/health` after a quiet window and, when
`ADAPTAI_MEASURE_TOKEN` holds a test account's personal API token, the first
`GET /api/chats` (a real authenticated, database-backed request). It then repeats both a few
times to show the warm level. It keeps only status codes and timings: no bodies, headers or
token. It refuses HTTP to remote hosts, credentials in the URL, redirects and out-of-range
budgets. It never calls a model.

1. **Before** (current production, without this change): pause the keep-alive workflow and
   other clients, wait the agreed quiet window (Render Free sleeps after about 15 minutes;
   use 30), check the Render logs show no request in that window, then:

   ```powershell
   $env:ADAPTAI_MEASURE_TOKEN = [Net.NetworkCredential]::new("", (Read-Host -AsSecureString "Test account API token")).Password
   uv run python scripts/measure_cold_start.py measure --origin https://adaptai-team2-api.onrender.com `
     --label before --idle-minutes 30 --build <deployed commit> --output reports/i4-before.json
   ```

2. Deploy this change through the normal promotion to `main`.
3. **After**: same quiet window, same checks, `--label after`, `--output reports/i4-after.json`.
4. Compare (refuses different targets, idle windows or request sets):

   ```powershell
   uv run python scripts/measure_cold_start.py compare reports/i4-before.json reports/i4-after.json
   ```

5. Re-enable the keep-alive workflow and record both reports, the Render log check and the
   commits on the card.

Do not call a warm observation a cold start; the `first` sample only counts when the logs
confirm the service was asleep. Remove the token variable afterwards
(`Remove-Item Env:ADAPTAI_MEASURE_TOKEN`).

## Cases and tests

`backend/tests/test_cold_start.py`:

| Case | Test |
|---|---|
| Dockerfile compiles dependency and app bytecode; runtime still never writes it | `test_dockerfile_precompiles_dependency_and_application_bytecode` |
| CI checks bytecode inside the built container | `test_ci_checks_bytecode_inside_the_built_container` |
| Bytecode check: found / missing / absent and exit codes | `test_bytecode_check_reports_found_missing_and_absent` |
| Remote HTTP, credentials, paths, queries refused; local HTTP allowed | `test_origin_must_be_https_without_credentials_or_path`, `test_local_http_is_allowed` |
| Token only from the environment and only a personal token | `test_token_only_from_environment_and_must_be_a_personal_token` |
| First and warm samples; no body or token in the report or output | `test_first_and_warm_samples_keep_no_body_or_token` |
| Without a token only health is measured | `test_without_token_only_health_is_measured` |
| Timeout / network failure visible, exit 1 | `test_timeouts_and_network_errors_are_visible_failures` |
| Redirects not followed | `test_redirects_are_not_followed_and_count_as_errors` |
| Invalid budgets stop before any request | `test_invalid_budgets_stop_before_any_request` |
| Compare: change per row; refuses different windows/targets; rejects tampered files | `test_compare_*` |

The image itself is built and checked by the CI containers job; it was not built locally.

## Manual test (G2)

1. Locally: `docker compose up --build -d --wait backend`, then
   `docker compose exec -T backend python - < scripts/check_bytecode.py` must print
   `precompiled` for every module and exit 0. Compare `docker compose logs backend` start-up
   time with a build of `develop` if you want a local before/after.
2. Run `measure_cold_start.py measure` once against your local backend
   (`--origin http://127.0.0.1:8000 --idle-minutes 0`) and check the report has timings only.

## Limits

Bytecode removes compilation time only; container start, Python start-up, imports and the
database connection remain. The keep-alive probe (PR #111) is still needed to avoid most cold
starts, and it only runs once on `main`. Rollback: revert this PR; there is no data change.
