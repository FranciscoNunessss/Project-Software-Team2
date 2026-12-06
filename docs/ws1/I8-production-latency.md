# I8 · Latência real em produção (5 e 20 utilizadores, primeira abertura no IDE)

Card: [I8 · Latência real em produção](https://app.clickup.com/t/1an3cktdygn).
Covers what I1 (#96) left out with its reduced scope: real inference under 5 and 20
concurrent users, and the first visible load in the IDE, before and after.

## What this change adds

### 1. Production runner: `scripts/measure_production.py`

Manual only. It never runs in CI. It drives the real product API, so it **uses the
production model quota**.

- Each simulated user is a separate **test account** with its own personal API token
  (Profile → API tokens, `adaptai_pat_…`). Tokens are read only from
  `ADAPTAI_MEASURE_TOKENS` (comma separated). They are never accepted on the command line,
  printed or written. Each token must be different; 5 users need 5 tokens, 20 users need 20.
- All users start together. Per user and round: create a chat, analyse a fixed synthetic
  task in it (`analysis`), send a fixed synthetic question over SSE and time the first
  `delta` with text (`chat_first_text`) and the `done` event (`chat_total`), then delete
  the chat (which also deletes its analysis).
- At the first rate-limit sign (HTTP 429, `provider_rate_limit` /
  `provider_insufficient_credits` in a 502 detail or an SSE `error`), no user starts a new
  round; the report says `"stopped": "rate_limited"` and compare refuses it.
- The report keeps only journey, user index, round, outcome, HTTP status and
  milliseconds. No task/answer text, chat or account ids, or tokens. `compare` refuses
  different targets, user counts, rounds, models, task sets, unrecorded models and stopped
  runs.

The test accounts' learning figures will include these analyses until the chats are
deleted; use dedicated test accounts that have accepted the Privacy Policy, never real
users' accounts.

### 2. IDE first opening (VS Code extension)

The existing opt-in latency capture could not see the first opening, because it can only
be started after the extension is active. The extension now always records, once per
activation and in memory only:

| Field | From the start of `activate()` to… |
|---|---|
| `activatedMs` | the end of activation |
| `viewResolvedMs` | VS Code creating the AdaptAI panel |
| `pageReadyMs` | the panel page reporting ready |
| `firstDataMs` | the panel receiving its first content, sign-in page or failure page |
| `firstDataTab`, `firstDataOutcome` | which tab, and `ok` / `signedOut` / `error` |

Nothing is sent anywhere. **AdaptAI: Show latency report** now shows it under `startup`
next to the existing samples. Later views and reloads never overwrite the first opening.

## Measurement procedure (operator)

Run on the frozen production version, at an agreed time, with the team told in advance.

1. Check the Groq organisation limits for the production key and agree the load: 5 users
   × 3 rounds is 15 analyses and 15 chat answers; 20 users × 3 rounds is 60 of each.
2. Make sure production is warm (one health request), so this is not a cold-start test
   (that is I4).
3. Set the tokens privately, run 5 then 20 users, and record the build and model:

   ```powershell
   $env:ADAPTAI_MEASURE_TOKENS = [Net.NetworkCredential]::new("", (Read-Host -AsSecureString "Comma-separated test-account tokens")).Password
   uv run python scripts/measure_production.py measure --origin https://adaptai-team2-api.onrender.com `
     --users 5 --rounds 3 --label before --model openai/gpt-oss-20b --build <commit> `
     --output reports/i8-before-5.json
   uv run python scripts/measure_production.py measure --origin https://adaptai-team2-api.onrender.com `
     --users 20 --rounds 3 --label before --model openai/gpt-oss-20b --build <commit> `
     --output reports/i8-before-20.json
   Remove-Item Env:ADAPTAI_MEASURE_TOKENS
   ```

4. IDE first opening: close VS Code, open it on a folder, open the AdaptAI panel, wait for
   it to show content, run **AdaptAI: Show latency report** and copy the `startup` block.
   Repeat 5 times (signed in, warm backend) and record build, VS Code version and machine.
5. After the improvements are deployed, repeat steps 2–4 with `--label after`, then:

   ```powershell
   uv run python scripts/measure_production.py compare reports/i8-before-5.json reports/i8-after-5.json
   uv run python scripts/measure_production.py compare reports/i8-before-20.json reports/i8-after-20.json
   ```

6. Record the reports, the comparison and the IDE figures on the card. A stopped run is
   recorded as such, never as a measurement.

The I2 ledger (`llm_calls`, export with `scripts/export_llm_usage.py`) holds the
server-side queue wait, duration and, with I7, the time to first text for the same
period, so client and server numbers can be put side by side.

## Cases and tests

`backend/tests/test_production_latency.py` (fake API, no network):

| Case | Test |
|---|---|
| Concurrent users, three journeys, first text ≤ total, chats deleted, nothing leaked | `test_concurrent_users_measure_three_journeys_and_clean_up` |
| Rate limit (502 detail) stops new rounds; chats still deleted | `test_rate_limit_stops_new_rounds_and_is_reported` |
| Rate limit in the SSE stream also stops | `test_sse_rate_limit_error_also_stops` |
| An answer with no text is an error, not a first text | `test_answer_without_text_is_an_error_not_a_first_text` |
| Other failures are errors and the run continues | `test_other_failures_are_errors_and_the_run_continues` |
| Timeouts recorded; chat deleted | `test_timeouts_are_recorded_and_the_chat_is_still_deleted` |
| Missing, wrong, repeated or too few tokens stop before any request | `test_tokens_are_checked_before_any_request` |
| Invalid rounds/timeout/pause/remote HTTP stop before any request | `test_invalid_settings_stop_before_any_request` |
| Only 1, 5 or 20 users | `test_only_1_5_or_20_users` |
| Compare: matching runs; refuses different load/model/stopped; rejects extra fields | `test_compare_*` |

`vscode-extension/test/diagnostics.test.js`:

| Case | Test |
|---|---|
| Each step once and in order, no capture needed, no identifiers, copy returned | `I8 first opening: each step once, in order, …` |
| Through the real panel: signed-out and failed loads end the measurement with their outcome | `I8 first opening through the panel: …` |

## Manual test (G2)

1. Local backend (`docker compose up -d postgres`, backend on `http://127.0.0.1:8000`, demo
   or evaluation-key provider), one local test account and token:
   `measure --origin http://127.0.0.1:8000 --users 1 --rounds 1 --label before`. Check the
   report has timings only and the chat is gone from the chat list.
2. Build the extension (`pnpm build` in `vscode-extension`), start it with F5, open the
   panel, run **AdaptAI: Show latency report** and check `startup` has all fields,
   `complete: true` and no names or ids.

## Limits

- Client-side numbers include the network between the operator and Render (Frankfurt);
  record where the run was made from.
- 20 users on Render Free and one Groq organisation may hit the provider limit; a stopped
  run is a finding about capacity, not a latency figure.
- The IDE figure depends on the machine and VS Code version; compare only like with like.

Rollback: revert this PR. No data, setting or migration changes.
