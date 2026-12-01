# I1 — Latency diagnosis: current delivery scope

Owner: Francisco Nunes. Updated: 1 December 2026.
Plan: [approved implementation and review corrections](I1-implementation-plan.md).
Report: [partial measured baseline](I1-baseline-report.md).

## Scope recorded after review

I1 delivers a bounded diagnostic runner, validated fake-provider journey captures,
existing limited live/health/IDE-host observations, explicit evidence gaps and
investigation options. It does not claim production concurrency capacity or that
all original latency requirements have been met. The I1 card remains open.

The review instructions supplied by Francisco Nunes on 1 December allocate:

| Original missing measurement | Follow-up |
|---|---|
| First request after verified inactivity, slow server startup, controlled before/after | I4 |
| Real analysis/chat with 5 and 20 isolated concurrent users | I8 |
| Initial visible IDE webview usability, distinct from host reload | I8 |
| Before/after production journey latency after the chosen improvements | I8, referencing I4's idle results |

Final project measurements require I2/I3 in develop and the agreed freeze of
prompts, rubric, models and catalogue. I1 implements neither the gateway nor a
hosting change. Follow-up implementation needs its own plan/approval and PR.

## Diagnostic requirements and cases

- Four original journeys: page usability, visible analysis, first visible answer
  and initial IDE usability; 1/5/20 users. Unmeasured cells remain unavailable.
- Isolated synthetic accounts; five rounds for local browser capture. Browser
  concurrency does not imply overlapping upstream provider calls.
- Monotonic milliseconds, nearest-rank p50/p95 over successful samples, attempts,
  failures, environment/build, source and warm/idle labels. Do not mix sources or
  add percentiles from separate steps.
- A loading placeholder or empty SSE event is not first answer text. API health
  and extension-host reload timings are distinct from visible UI measurements.
- Bounded attempts/concurrency/deadlines; stop on quota exhaustion; preserve failed
  observations and cancellations. Inject failures only in the isolated local setup.
- Timing artifacts contain allowlisted numeric/status metadata, never task text,
  answers, account identifiers, headers, credentials or exception bodies.
- Keep source/configuration differences explicit in comparisons. Small samples and
  unverified cold conditions do not establish an SLA or root cause.
- Concurrent browser latency diagnostics are opt-in `@latency` tests. Ordinary CI
  skips them; no 20-user diagnostic may block routine pull requests.

The original provisional product targets remain historical reference values:
analysis p95 <15 s; first chat text <3 s; warm page changes p95 <1 s; first request
after 30 minutes idle <5 s; zero silent failures at 20 users. No numerical IDE
initial-load target was agreed. Test assertion budgets are not these targets.

## Acceptance

Automated cases and exact commands are mapped in the plan. Human G2 needs actual
build/environment, user count, outcomes and observed times, including waiting,
first text, Stop/partial text and visible errors. The earlier generic “tested”
statement is insufficient. Report the scope allocation on the I1 card, maintain
I4/I8 follow-up traceability, obtain green current-revision CI and independent G3.
No human test, PO approval, missing measurement or task closure is inferred.

The original specification/history is retained in the
[verified evidence archive](https://drive.google.com/file/d/1Zt3mGgCQWNfHpJH__1UwXgKPbcb7VEmx/view?usp=drivesdk).
