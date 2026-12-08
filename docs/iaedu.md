# IAedu / GPT-5.5: optional chat model

Card: [IAEDU/GPT-5.5 optional chat](https://app.clickup.com/t/1an3ckteyh1).
G1 approved by Francisco Nunes in the development chat, 8 December 2026.
Architecture Owner José Moura informed on the card. Human review pending.
The developer explicitly delegated the functional preview check to Codex; the agent's
result is recorded below and is not attributed to a human tester.

## Behaviour

Groq remains the Auto chat default and the project's task assessor. Selecting IAedu
changes only the chat answer, never Analyse, the Educator or the Prompt Coach.
The picker and the selected chat show that GPT-5.5 via IAedu may be slower and that
the free account has limited credits. The remaining message count is unknown;
the app does not invent a quota or promise a response time.

The team's supplied 6 December comparison found a 9.5 s median analysis versus
1.9 s for Groq and about 2.5 s per full chat answer versus 0.65 s. Those are single-run
observations on an older experimental branch, not production guarantees or measurements
of time to the first token. They do not justify changing the task assessor.

## Server configuration

Set these variables in the backend process environment or the Render dashboard:

| Variable | Meaning |
|---|---|
| `ADAPTAI_IAEDU_ENDPOINT` | HTTPS endpoint supplied by IAedu; no URL credentials, query or fragment |
| `ADAPTAI_IAEDU_CHANNEL_ID` | Channel supplied by IAedu, configured to use GPT-5.5 |
| `ADAPTAI_IAEDU_API_KEY` | Secret key supplied by IAedu; never paste it into chat or logs |
| `ADAPTAI_IAEDU_MODEL` | Display/model identity of that channel, default `gpt-5.5` |

All fields must be configured before IAedu appears. Restart the backend after changes.
The channel controls the actual model; the request cannot select or verify it.
This is IAedu's agent API, not the OpenAI API and not a ChatGPT subscription.
Keep the Groq variables as they are. Disabling the IAedu key hides this optional choice.
The key reported as shared in the comparison must be regenerated before live use.

The endpoint and channel are server configuration only. No user-supplied URLs or
personal IAedu keys are accepted through the app. Inference uses only the configured
HTTPS destination and does not follow redirects with the credential.

## Contract, privacy and limits

The [official Python example](https://docs.iaedu.pt/books/funcionalidade-api/page/exemplo-python)
documents multipart fields `channel_id`, `thread_id`, `user_info`, `message`, an `x-api-key`
header and JSON-line token events with `type=token` and `content`.
System instructions and bounded chat history are folded into the single message field.
Every call gets a new random thread ID; `user_info` is empty. The selected chat text
still goes to this external agent, whose own instructions and retention are controlled
by IAedu; no claim is made that a fresh thread deletes upstream data.

Tokens are forwarded as they arrive. Metadata/full-message events do not duplicate
the answer. Stop closes the HTTP stream; the overall request deadline and local output
size bound prevent an unbounded response. These bounds cannot guarantee the upstream
spend, because IAedu exposes no enforceable token limit. Calls are not retried automatically.
Quota/credit failures remain visible; switching to Groq requires the user's action.

Calls, status and latency use the existing ledger, with token counts and costs unreported.
No migrations, catalogue entries, rubric changes, capability ratings or fake prices are added.
IAedu is excluded from automatic model evaluations so they cannot consume its free credits.
It is not recommended as a rated model or used as an assessment fallback.

## Validation and release

`test_iaedu.py` exercises synthetic HTTP streaming, the multipart request, thread
isolation, cancellation, timeouts, redirects, failures and output validation.
`test_chat_iaedu.py` checks opt-in selection, consent, Groq defaults/assessment,
disabled configuration, absent automatic evaluations, unknown usage and quota errors.
`e2e/iaedu.spec.ts` covers the warnings, exact choice, Analyse and a manual Groq retry.
These are contract tests, not evidence of model quality or live quota.

Before release, run the AGENTS checks, confirm a rotated key and the channel's actual
model, then perform G2 with a synthetic chat and record first-text/full-answer timings,
quota errors if observed, and provider identity. The real integration has not yet been
tested from this worktree. No automatic production activation is part of this change.

## Checks recorded on 8 December 2026

- Ruff lint, Ruff format check, `git diff --check` and the frontend production build passed.
- The complete backend run used four isolated workers: 1,295 passed, 10 failed.
  The failures included Windows TCP `Address already in use` while suites were running
  concurrently and an unset `ADAPTAI_TEST_DATABASE_URL`. All 10 passed when repeated
  serially with that variable set to the disposable local PostgreSQL database.
- After the final comparison-pool correction, all 58 IAedu, assessor and LLM-configuration
  tests passed. Combined backend coverage was 96%; the required four-module coverage
  check passed at 99% (minimum 80%). This is not a claim that one complete run was green.
- The complete browser run had 70 passes, 3 failures and 4 deliberately skipped latency
  scenarios. After the final correction, all 24 affected chat, feedback, Coach and IAedu
  browser tests passed serially. The IAedu choice remains excluded from the analysis
  comparison and its unrated-model notes, as well as from automatic evaluations.
- Container checks and the module-removal drill have not been run locally; CI still
  needs to exercise them. Real IAedu inference, model identity, quota and quality
  evaluation remain **NOT RUN**, pending the endpoint/channel and safe key configuration.
- The local G2 preview uses deterministic fake models on `http://127.0.0.1:8544/`.
  It does not spend provider credits or validate production model quality. On the developer's
  explicit request, Codex checked the UI in a fresh browser account: Auto/Groq was the
  default; selecting GPT-5.5 displayed the latency/credits notice; Analyse still named
  Groq; Send produced the synthetic GPT-5.5 answer; a simulated quota failure remained
  visible until the manual Groq retry, which answered and restored Auto without the
  IAedu notice. All of these exploratory checks passed. This is agent verification,
  not a human G2 result or a live IAedu evaluation. No deployment has been made.
