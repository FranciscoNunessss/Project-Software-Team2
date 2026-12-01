# I1 — Partial baseline and delivery evidence

Owner: Francisco Nunes. Updated: 1 December 2026.
Status: partial diagnostic baseline; I1 remains open. Human G2 needs detailed
results, current-revision CI must be green and another colleague must provide G3.
Plan/specification: [delivery plan](I1-implementation-plan.md), [current scope](I1-spec.md).

## Scope and evidence boundaries

The 1 December review instructions supplied by Francisco allocate verified idle/
cold-start before/after measurements to I4, and real 5/20-user inference plus
initial visible IDE loading and before/after journey comparisons to I8. This
allocation is recorded on the [I1 card](https://app.clickup.com/t/1an3cktb6h8).
Final project measurements wait for I2/I3 in develop and the agreed AI-input freeze.
No missing cell, PO identity/approval, production improvement or task closure is
inferred from the allocation.

There is a limited real sequential one-user sample, as well as local fake-model
captures, HTTP health checks and IDE-host timings. These sources answer different
questions. None establishes real 5/20-user analysis/chat capacity, visible initial
IDE usability or a verified cold-start result.

## Final local fake-provider diagnostic — 1 December

Run deliberately with `ADAPTAI_RUN_LATENCY=1`, outside ordinary CI: four tests
passed in 1.4 minutes, including the slow-Profile regression. Capture scenarios
used 1, 5 and 20 isolated synthetic accounts, five rounds and three visible journeys:
390 successful observations, zero failed outcomes. These are automated diagnostics
launched manually by the agent, not a developer's human G2 result.

Accounts/Profile are warmed sequentially before measured batches. Each measured
phase releases all requested users together; this does not prove simultaneous
upstream model calls. Timings include Playwright orchestration and observation,
shared-machine contention and fake-provider execution. Assertions/actions have
30-second budgets; the whole scenario is bounded at ten minutes. Those limits
are not product latency targets. Normal CI skips all four `@latency` cases.

| Journey | Users | Successful / attempted | p50 ms | p95 ms |
|---|---:|---:|---:|---:|
| Profile revisit to usable preferences | 1 | 5 / 5 | 59.71 | 60.40 |
| Profile revisit to usable preferences | 5 | 25 / 25 | 106.92 | 123.27 |
| Profile revisit to usable preferences | 20 | 100 / 100 | 261.37 | 367.21 |
| Analyse to visible recommendation/table | 1 | 5 / 5 | 163.59 | 179.63 |
| Analyse to visible recommendation/table | 5 | 25 / 25 | 427.36 | 550.19 |
| Analyse to visible recommendation/table | 20 | 100 / 100 | 2016.21 | 2428.95 |
| Send to first visible answer | 1 | 5 / 5 | 120.16 | 127.64 |
| Send to first visible answer | 5 | 25 / 25 | 276.18 | 303.96 |
| Send to first visible answer | 20 | 100 / 100 | 1085.26 | 1289.97 |

IDE initial visible load is unavailable at all three concurrencies. Percentiles
use nearest rank over successes. Five repetitions of an account are repeated
measurements, not independent random users; small samples do not establish an SLA.

One canonical [capture](I1-browser-fake-capture.jsonl) and a
[computed summary](I1-browser-fake-report.json) are retained. The summary records
the source commit, dirty state and exact test-file SHA256; the final documentation
commit does not retroactively change the captured build identity. Raw samples are
not duplicated inside the summary. [Validation](I1-ci-fix-validation-2026-12-01.json)
records the deterministic pre-fix failure, corrected repetitions and current checks.

## Real sequential browser sample — 22 November

Five rounds with one synthetic authenticated browser account; ten approved
foreground model actions, all successful. Backend `74d6872`, model
`openai/gpt-oss-20b`; frontend source commit was unverified. Keep these historical
observations separate from the current local build and all fake-provider data.

| Journey | Users | Successful / attempted | p50 ms | p95 ms |
|---|---:|---:|---:|---:|
| Profile revisit to usable preferences | 1 | 5 / 5 | 785.98 | 1034.65 |
| Analyse to visible recommendation/table | 1 | 5 / 5 | 5599.98 | 6011.76 |
| Send to first visible answer | 1 | 5 / 5 | 2318.37 | 2603.52 |

Real 5/20-user inference cells remain unavailable and belong to I8. One example
showed 2786 ms inside the backend versus 4529.59 ms to the visible analysis. The
residual includes network/rendering/observation overhead and is not a provider-only
or browser-only attribution. Do not subtract unrelated percentile values.
[Capture](I1-browser-live-2026-11-22.jsonl),
[summary](I1-browser-live-report-2026-11-22.json).

## Health, host and idle observations

- **Health, 22 November:** 130/130 HTTP 200 responses at 1/5/20 concurrency,
  zero model actions. p50/p95 milliseconds: 74.70/156.44, 76.91/166.01 and
  178.20/200.51 respectively. A short warm health burst does not establish database,
  authenticated journey, provider or sustained-load capacity.
  [Summary](I1-api-health-load-2026-11-22.json); raw metadata in the archive below.
- **IDE host, 24 November:** 38 successful timing records, comprising 33 API reads
  and five host reloads. Reload p50/p95 1705.5/1789.7 ms. Existing installed 0.3.0
  and backend `74d6872`; these boundaries exclude visible webview rendering. Native
  geometry/targeting faults invalidated initial-load observations. I8 owns the
  missing visible initial-load measurement. [Evidence](I1-ide-host-2026-11-24.json).
- **Idle attempt, 24 November:** six HTTP 200 responses, but logs show intervening
  traffic and server startup before the observation. `idle_condition_verified`
  remains false; this is inconclusive, not a cold-start latency claim. I4 needs a
  controlled before/after trial. [Evidence](I1-api-idle-2026-11-24.json).

## Investigation priorities and historical options

These are investigation priorities, not three proven production root causes:
analysis execution/delivery boundaries; IDE metadata reads on the critical path;
and server lifecycle after inactivity. I8/I4 need controlled measurements before
attributing gains to provider, SQL, client rendering or hosting.

The 24 November options retained in the archive were free compute ($0), Render
0.5c-512mb ($7/month) and 1c-2g ($25/month), USD compute only. They are dated
historical advertisements, not current quotations or spending approval. Original
sources: [Free](https://render.com/docs/free.md),
[compute plans](https://render.com/docs/compute-plans.md),
[pricing](https://render.com/pricing.md#compute). No paid plan, keep-alive,
deployment or production performance fix was enabled by I1.

## Human manual acceptance — G2 pending

The 25 November “já está testado” statement is retained as history. It does not
supply the build, per-case outcomes, user counts or observed times now required by
review. Automated Playwright results above must not be relabelled human G2.

The developer records the actual values below on the intended build. One local
synthetic user is sufficient for this UI/tooling smoke; real 5/20-user inference,
visible initial IDE and cold-start acceptance remain explicitly allocated to I8/I4.
Do not inject deliberate failures or extra load into production.

| Human check | Build/environment | Users | Attempts/outcome | Observed time/boundary |
|---|---|---:|---|---|
| Profile page becomes usable | Pending | Pending | Pending | Navigation to usable preferences |
| Analyse displays recommendation and coverage | Pending | Pending | Pending | Submit to visible result |
| Send displays first non-empty answer | Pending | Pending | Pending | Send to first text |
| Stop retains partial text | Pending | Pending | Pending | Record action and retained text |
| Controlled stream error is visible | Pending | Pending | Pending | Record error/recovery result |
| Diagnostic report labels sources, failures and missing cells correctly | Pending | Pending | Pending | Record inspected file/build |

Use the isolated fake-provider stack: start `uv run python e2e/server.py` from the
root, then from frontend set `PORT=8543` and
`ADAPTAI_API_PROXY=http://127.0.0.1:8100` in that process and run
`pnpm dev --host 127.0.0.1`. Open http://127.0.0.1:8543 and use synthetic accounts.
Keep actual elapsed times distinct from backend-reported timings. Record who
performed/verified each case; the agent does not fill human-verification fields.

## Evidence retention

Only the final local capture/summary, distinct historical live/health/host/idle
observations, current validation and this report remain in the PR. Earlier full
reports, repeated captures, screenshots, initial functional report, handoff and
old validation records are preserved in the
[verified Drive archive](https://drive.google.com/file/d/1Zt3mGgCQWNfHpJH__1UwXgKPbcb7VEmx/view?usp=drivesdk)
(23 files, 219457 bytes; SHA256
`5232eb17ab1771f136c89ecde18de618b1f1dcfa4290139b3dc9bb3b2e7b0247`).
Sharing permissions were not changed. Archiving preserves historical provenance;
it does not grant human acceptance or close I1.
