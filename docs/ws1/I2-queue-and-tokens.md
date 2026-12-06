# I2: bounded model calls and token accounting

Card: [I2 · Fila e contagem de tokens](https://app.clickup.com/t/1an3cktdfay).
G1 approved by Francisco Nunes in the development chat, 1 December 2026;
Architecture Owner notified on the card. G2 is recorded below; independent G3 is required.

## Scope and integration

`providers._invoke` admits and records each structured attempt, including the existing
retry. `providers.chat_model` returns an adapter that admits and records plain completions
and streams. This covers analysis, Educator, Prompt Coach, chat, model checks and the
evaluation/measurement runners using those factories. Injected fake model factories do
not simulate provider consumption and are not recorded as real calls.

The quality-eval and measure-models workflows now provide disposable PostgreSQL for this
accounting dependency. Both export numeric records even when inference fails, and retain
the JSON export as a GitHub artifact for 30 days rather than losing all accounting when
the service container stops. Export uses only an allowlist of ledger columns, never model
credentials or dotenv files. An empty export means no recorded attempts, not a measured
evaluation. Workflow triggers, model settings and secret names/values are unchanged;
I3's evaluation-key changes remain in the separate PR #113.

No prompts, rubric, catalogue, model selection or generation parameters change. No new
automatic retries are added. SDK retries remain disabled. The optional Prompt Coach and
chat can still be removed: the ledger and migration do not import either module.

Groq streaming reports numeric usage under `x_groq.usage`; a small compatibility subclass
passes that numeric object to the existing parser in the pinned `langchain-openai`.
It does not retain Groq request IDs, debug data, text or error bodies. A simulated HTTP/SSE
test covers the actual SDK conversion. The provider schema is documented in
[Groq's streaming types](https://github.com/groq/groq-python/blob/main/src/groq/types/chat/chat_completion_chunk.py).
The private SDK conversion override needs revalidation when upgrading the locked SDK.

## Admission policy

| Process variable | Default | Meaning |
|---|---:|---|
| `ADAPTAI_LLM_CONCURRENCY` | 2 | Concurrent active calls per credential/provider group |
| `ADAPTAI_LLM_QUEUE_CAPACITY` | 20 | Waiting calls per group; active calls are additional |
| `ADAPTAI_LLM_QUEUE_TIMEOUT_SECONDS` | 30 | Maximum admission wait; separate from provider timeout |
| `ADAPTAI_LLM_MIN_INTERVAL_SECONDS` | 0 | Minimum start spacing; 0 disables spacing |
| `ADAPTAI_LLM_RATE_LIMIT_COOLDOWN_SECONDS` | 30 | Shared pause for later calls after a provider 429 |

These are operational defaults, not measured provider quotas. FIFO waiters share one
thread-safe gate across event loops within the process. Every attempt re-enters admission;
streaming holds its slot until completion, error or close/Stop. A cancelled waiter leaves
the queue. Full queue maps to the existing safe `provider_unavailable` message; exhausted
wait maps to `provider_timeout`. Local backpressure must not trigger the one-hour model
quarantine reserved for actual provider quota failures (ADR-014 A11); a regression test
checks this interaction. No task content or internal queue state is exposed.

Groups are scoped by database/schema, provider and a process-salted credential digest;
models sharing that credential share admission. No digest is persisted or logged. Up to
512 groups are retained; only idle groups outside cooldown/spacing may be evicted. If all
groups are in use, new groups are rejected safely. Keep the same admission configuration
for all calls in a server process.

The Docker entrypoint currently starts one Uvicorn process. This gate is **not distributed**:
multiple processes/instances multiply the caps. Separate keys in one provider organization
can also share quota. This implementation does not enforce a tokens/minute budget, does
not know organizational external traffic and cannot guarantee absence of 429s. Before
running measurements, the operator checks actual organization/model limits and chooses
start spacing (at least `60 / allowed requests per minute` for the process allocation),
concurrency and workload token size accordingly. TPM exhaustion can still happen. Keep
one process/instance for this policy; distributed admission or a TPM reservation algorithm
requires its own approved design before scaling. No production settings are changed here.

## Durable record and privacy

Migration `018_llm_calls.sql` adds the core `llm_calls` table. Each UUID identifies one
attempt; retries are separate rows because they may consume tokens independently. Fields:
provider, model, operation, status, timestamps, admission wait/duration, reported input,
output/total tokens, usage completeness and a safe error code. I7 adds `first_output_ms`
(migration 019, see `I7-streaming-first-text.md`). No user/session identifier,
prompt, answer, credential, credential digest or provider response body is stored.
WS3 T2 links a call to its user in a separate table (`llm_call_owners`, migration 021, see
`docs/ws3/README.md`); `llm_calls` itself stays anonymous.
Error codes are restricted to an allowlist; arbitrary relay/client error strings become
`provider_unavailable` rather than being persisted or exported as if they were metadata.

Counts come only from provider/SDK usage metadata, including streaming usage chunks.
Missing values are SQL NULL, never an estimated count or invented zero. A reported zero
remains zero. `reported` means all three counts exist, `partial` means only some exist,
`missing` means none exist. Streaming counts follow the SDK's additive usage chunks.
Cancelled streams may never receive final usage; report that incompleteness honestly.
An invalid structured response can still have billable reported tokens, so its counts
are retained despite failure. SDK exceptions without usage remain unknown.

An intent row is committed before inference. Accounting has its own transaction so caller
rollbacks cannot erase consumed usage. If accounting fails, inference is refused or a safe
failure is surfaced; a fixed log message includes only the random attempt ID. Process
termination can leave `queued`/`running` rows with unknown outcome: they are not successful
calls and must be included in data-quality counts. Exactly-once reconciliation with a
provider after a crash is outside this PR.

The existing migration mechanism enables RLS with no client policies; the ledger has no
public API. It is anonymous operational metadata, independent of user history deletion.
No automatic ledger expiry is introduced: the operator/Architecture Owner must include
its storage growth and retention in operation policy. No existing records are modified.
Rollback requires a forward-compatible follow-up: reverting application code does not
remove a migration already applied; do not delete rows/tables to roll back this PR.

Operator aggregate (database owner, never a public endpoint):

```sql
SELECT provider, model, status, usage_status, count(*) AS attempts,
       sum(input_tokens) AS known_input_tokens,
       sum(output_tokens) AS known_output_tokens,
       sum(total_tokens) AS known_total_tokens
FROM llm_calls
GROUP BY provider, model, status, usage_status;
```

Report missing/partial/unresolved attempts beside totals. A sum of known counts is not a
complete spending/savings measurement when usage is incomplete. Final AI measurements
still require I2 and I3 to be merged into develop and the agreed freeze.

## Cases and checks

`test_llm_runtime.py` covers FIFO, full queue, waiting timeout/cancellation, maximum active
calls, thread/event-loop sharing, spacing, 429 cooldown, safe errors, SQL NULL versus zero,
stream close/partial usage, structured retries and invalid-output usage, actual Groq
SDK/SSE conversion, persistence across restart/caller rollback and RLS. Existing provider,
chat and configuration tests verify compatibility. Full repository checks are recorded
with the delivered commit; local Windows SQLite cleanup remains a known develop issue
whose connection-closing fix is in PR #96.

## Manual G2

With the disposable local PostgreSQL test service available, from the I2 worktree:

```powershell
& '../../.venv/Scripts/python.exe' scripts/check_llm_usage.py
$LASTEXITCODE
```

Expected: six synthetic calls, 48 synthetic tokens, six successes, peak concurrency 2,
at least one queued call, `passed: true`, exit 0. This verifies real local persistence and
queueing, not real provider latency/quota. The generated `test_i2_*` schema is removed by
the script; it never uses the production database variable or calls a provider by default.

For a real account check, privately set `EVAL_GROQ_API_KEY` from the separate evaluation
organization, then run the same command with `--live`. This explicitly makes one synthetic
task assessment on Groq and compares the reported usage to the durable row. Expected:
`live.ledger_matches: true`, status succeeded, `passed: true`, exit 0. Without that key it
stops with NOT RUN / exit 3 before creating a schema or provider client. Never use a
production key or paste any credential into chat/logs. Record the sanitized output,
environment, commit and account-usage confirmation. Supplied G2 results are recorded below.

## Validation record, 1 December 2026

- Agent: 124 compatibility tests passed (runtime, providers, chat, model configuration).
  Additional manual-client checks passed: six tests including mismatch/failure reporting,
  and one full chat-event/SDK stream-close propagation test.
- Ruff lint/format and frontend frozen build passed. Playwright: 66 passed (2.4 minutes).
  Full local backend: 1076 passed, 6 failed, two existing FastAPI deprecation warnings;
  96% total coverage and core gate passed at 99%. Four failures are unchanged Windows
  SQLite snapshot cleanup (fix in #96). The other failures were one database connection
  timeout and one missing `ADAPTAI_TEST_DATABASE_URL` in the RLS test. With the disposable
  test URL set explicitly, both cases passed alongside all 25 final I2 tests (27 passed).
  The local full run is not described as green; Linux CI must confirm the delivered head.
- Developer G2 synthetic at `136c189`, Windows PowerShell: six calls, 48 synthetic tokens,
  four queued calls, six successes, peak concurrency two, passed true, exit 0.
- Developer's first real attempt had no evaluation variable and returned NOT RUN; exit
  code was not supplied. After privately defining it, `--live` returned
  `invalid_provider_output`, passed false, exit 1. This is not a successful live G2.
  No key, task text or provider response body was supplied to the agent.
- The manual client now reports safe attempt status/counts on real-model failure before
  cleaning its test schema. This diagnostic change does not change model inputs/retries.
- Developer repeated the real test successfully in the same I2 worktree at `fc872d3`
  with a formatting-only local script change: Groq `openai/gpt-oss-20b`, input 2249 /
  output 1052 / total 3301 tokens, `ledger_matches: true`, one successful attempt,
  usage status reported, wait 0 ms, duration 1500 ms, error null, passed true, exit 0.
  The synthetic part again reported 6 calls, 48 tokens, 4 queued, 6 successes, peak 2.
  Exact execution time not supplied. The evaluation key was entered privately and removed
  from the process environment after the check. Separate-account ownership/use had been
  confirmed by the developer during I3; no fresh account-dashboard observation was supplied
  for this I2 run. Positive G2 is recorded; full checks and independent G3 remain pending.
