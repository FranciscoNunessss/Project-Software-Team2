# I1 — Delivery plan and review corrections

Owner: Francisco Nunes. Updated: 1 December 2026.
G1: measurement tooling approved 20 November; SQLite connection-lifetime fix
approved the same day. Feedback integration maintenance approved 27 November.
The 1 December review instructions explicitly authorise the develop refresh,
evidence cleanup, manual-only latency diagnostics and scope/G2 corrections.

## Delivered scope

- `scripts/measure_latency.py`: bounded simulation, strict timing-metadata imports,
  health-only probes, percentiles and explicit missing/incompatible cells.
- `backend/tests/test_latency_measurement.py`: outcome accounting, budgets,
  deadlines, concurrency, privacy, invalid input and comparison cases.
- `e2e/latency.spec.ts`: opt-in, tagged `@latency`, fake-provider visible journeys;
  1/5/20 isolated accounts, five rounds, three journeys. Ordinary CI skips this
  whole file unless the operator explicitly sets `ADAPTAI_RUN_LATENCY=1`.
- `backend/migration_tools/sqlite_import.py` and `backend/tests/test_postgres.py`:
  explicitly close read-only snapshot connections. The SQLite transaction context
  alone does not close them; Windows temporary-copy cleanup previously failed.
  Success/error regressions prove closure and unchanged source bytes. No SQL or
  stored-value change.
- `vscode-extension/test/integration.test.js`: strengthen the already-integrated
  editable-feedback check: repeat save leaves changes=0, edit gives changes=1,
  one task/latest answer totals and no UI error. The rebase preserves develop's
  Team integration. Synthetic accounts now accept develop's Privacy Policy via
  its public browser-session routes before tokens/data are requested. The first
  integration run exposed the stale setup (1 passed, 11 failed); after adapting
  the setup all 12 passed. No policy gate is disabled and no extension product
  source changes.
- README, hosting/cloud/extension guides and this I1 specification/report: describe
  commands, timing boundaries, evidence locations and limitations.

## Review corrections and cases

The old push job exhausted its 180-second scenario budget. Its partial 20-user
capture had 120 samples, 113 successful and seven failed five-second assertions;
its retry failed the Profile-readiness assertion before recording any samples.
Local reproduction of the original 20-user case passed, so it was intermittent.
A deterministic six-second local Profile-response delay reproduces the old
five-second assertion failure. It passes with the corrected warm-up helper.

Warm each isolated account/Profile before releasing measured batches. Use
30-second assertion/action budgets and a bounded ten-minute scenario budget.
These are observation budgets, not changed product latency targets. Keep all
content assertions, durations, outcome records and exact sample counts. Finish
recording a failed batch, then stop before a dependent journey. Never turn a
failed observation into a successful fast result.

| Case | Verification |
|---|---|
| Slow setup exceeds five seconds | `I1 warm-up waits for a slow Profile response before starting the capture`; failed before correction, passes after |
| Warm visible journeys at 1/5/20 users | Three capture cases, 390 samples per run; each account keeps five rounds |
| Load stays outside normal CI | Ordinary full Playwright run leaves the four `@latency` cases skipped; explicit opt-in runs them |
| Missing/failed samples, bounded probes, sanitisation | `backend/tests/test_latency_measurement.py` and privacy-marker tests |
| SQLite cleanup on success/error | `test_sqlite_snapshot_closes_connection_before_removing_copy`, both parameters |
| Feedback replacement without duplicate task | Existing extension integration strengthened; separate real-local-API integration run |
| Policy acceptance before token/data access | Integration setup asserts cookie auth before acceptance, accepted version, then token auth; Team browser accounts use the same public routes |

## Commands

Ordinary CI/local correctness suite (no concurrent latency load):

```powershell
cd e2e
pnpm install --frozen-lockfile
pnpm exec playwright test
```

Deliberate local diagnostic run, against the isolated fake-provider stack only:

```powershell
cd e2e
$env:ADAPTAI_RUN_LATENCY = '1'
pnpm exec playwright test latency.spec.ts --grep '@latency' --retries=0
Remove-Item Env:ADAPTAI_RUN_LATENCY
```

Record the actual build, machine/environment, sample counts, failures and elapsed
observations. The opt-in is a test-run flag, never a production application setting.
No extra production/provider load is authorised by these commands.

## Scope and gates

As requested in the 1 December review, I1 delivers diagnostics and a partial
baseline. I4 owns controlled first-after-idle/cold-start before/after evidence;
I8 owns real 5/20-user inference and initial visible IDE-load measurements, then
before/after comparisons. Final project measurements wait for I2/I3 integration
and the agreed AI-input freeze. I1's local fakes/health/host results do not replace
those measurements. The I1 card records this allocation and remains in progress.

G2 is pending sufficient developer evidence: build/environment, cases, number of
users, attempts/results and observed times, plus Stop/partial-text/error checks.
The 25 November statement “já está testado” remains historical and is insufficient
by itself. Automated diagnostics are labelled separately. G3 approval/merge belongs
to another colleague. No missing result or individual PO approval is invented.

Exact current checks: [validation record](I1-ci-fix-validation-2026-12-01.json).
Historical reports, captures, screenshots and old validation records:
[verified Drive archive](https://drive.google.com/file/d/1Zt3mGgCQWNfHpJH__1UwXgKPbcb7VEmx/view?usp=drivesdk).
