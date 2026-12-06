# I4 — Keep the backend warm

Owner: Francisco Nunes. G1 approved in Codex chat, 1 December 2026.
Card: [I4 — Acabar com os arranques lentos](https://app.clickup.com/t/1an3cktdf4k).
Branch: `agent/i4-keep-alive`. This is separate from I1/PR #96 and from I3.

## Scope and operation

`.github/workflows/keep-alive.yml` sends a bounded HTTPS GET only to the existing
public `https://adaptai-team2-api.onrender.com/api/health` endpoint. That route
returns health metadata; the workflow has no provider keys and calls no analysis,
chat, evaluation or account endpoint. It uses no checkout, repository write or
deployment permission. No application, schema, model, rubric, paid hosting or
credential change is introduced.

The schedule is every five minutes at minutes 2, 7, 12, …, 57 UTC. A manual
`workflow_dispatch` trigger uses the same probe. Runs share one concurrency group,
do not cancel an in-flight probe, and have a four-minute job limit. Each curl
attempt has a ten-second connection and ninety-second request timeout, with at
most one retry and a bounded retry window. Logs contain HTTP status, elapsed
seconds and an exit code on failure; response bodies/headers are discarded.
Non-200 responses, network errors and timeouts fail visibly. Redirects are not
followed or accepted as success.
`total_seconds` is curl's final-transfer duration; the Actions job duration also
includes any first attempt/backoff. Do not treat the final-attempt value as the
entire retry sequence or as visible-user-journey latency.

This mitigates idle cold starts; it does not guarantee continuous availability.
[Render Free](https://render.com/docs/free.md) sleeps after fifteen idle minutes,
may restart services, and shares 750 running hours per workspace/month. Continuous
operation of one instance consumes about 720 hours in a thirty-day month or 744
in a thirty-one-day month, before other services/instances. The existing free
compute plan is unchanged.

[GitHub scheduling](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)
can be delayed or dropped under load; public-repository schedules are disabled
after sixty days without repository activity. Choosing an off-hour-boundary
minute reduces one known contention point but does not remove that limitation.

## Activation and pausing

The repository's default branch is `main`. GitHub only schedules the default
branch's workflow; merging into `develop` alone does not activate this job.
Promote it through the normal reviewed release flow. The agent never pushes to
main/develop, approves or merges. The manual Actions button also requires the
workflow to have reached the default branch. Before that, validate the exact bash
step locally and review the workflow; do not claim a GitHub manual run happened.

After promotion, in GitHub Actions open **Backend keep-alive** and select **Run
workflow** for a deliberate check. Record the run link, source commit, UTC time,
HTTP result and measured duration. Use **Disable workflow** to pause both scheduled
and manual runs, and **Enable workflow** to resume normal operation. Disabling a
workflow does not cancel an already-running job; let it finish before starting a
controlled idle window. These are operator actions, not automatically performed
by this change.

## Cases and validation

| Case | Required evidence |
|---|---|
| Health returns HTTP 200 | Exact bash step succeeds and logs status/time; no body |
| Non-2xx, redirect, refusal or timeout | Controlled local endpoint: nonzero exit, bounded duration, metadata only |
| Transient failure | At most one retry, then success/failure remains visible |
| Recurring calls cannot overlap in execution | Fixed concurrency group and four-minute job deadline checked in workflow review |
| Ordinary pull requests | No push/pull_request trigger; no keep-alive job is added to their required checks |
| Schedule/manual activation | Document default-branch requirement; verify actual run only after normal promotion |
| Idle/cold comparison | Pause probe and other clients, verify quiet interval in server logs, record before/after separately |

Architecture Owner notification is recorded on the card before any production
health probe. It is not approval on the owner's behalf. Local automated checks
and any agent-launched health observation are distinct from developer G2.

### Recorded agent validation — 1 December 2026

YAML trigger/permission/concurrency/target/budget checks and `bash -n` passed.
The exact probe logic was exercised against a controlled local HTTPS server,
with only a local test CA and shorter test time budgets (0.3 seconds per attempt)
to make timeout tests bounded. Production TLS verification/budgets were unchanged.
The synthetic response-body marker never appeared in stdout/stderr.

| Local case | Attempts | Exit | Wall seconds | Result |
|---|---:|---:|---:|---|
| HTTP 200 | 1 | 0 | 0.109 | Success |
| HTTP 503 persists | 2 | 22 | 1.094 | Visible failure |
| HTTP 302 | 1 | 1 | 0.094 | Refused; redirect not followed |
| HTTP 503 then 200 | 2 | 0 | 1.109 | One retry, success |
| Timeout | 2 | 28 | 1.672 | Visible failure within shortened test budget |

Two initial fixture runs failed because of Windows curl/local TLS compatibility.
After Francisco authorised continuing, explicit local CA trust and a correct
Content-Length fixed the fixture. The success above did not disable certificate
verification or alter the production probe. A timed-out fixture connection can
produce a local server-side connection-aborted message; the client timeout and
bounded attempt assertions passed.

The unmodified production probe then returned
`http_status=200 total_seconds=45.555045`, exit 0. This was an agent-launched health
observation after the AO notification, with no verified idle interval; it is not
human G2, a proved cold-start measurement or a before/after improvement. No
periodic workflow has been enabled and no hosted plan has changed.

## Manual acceptance — developer-reported local G2

On 1 December, Francisco supplied his actual PowerShell console output from this
worktree after being given build `032808c` and the extracted probe command. One
HTTP client returned `http_status=200 total_seconds=0.256831`; `$LASTEXITCODE` was
`0`. The workflow source was unchanged. This records his supplied result; an
exact UTC execution time and a verified idle interval were not supplied.

This is the pre-promotion local-equivalent G2, not a GitHub manual/scheduled run
or proof of continuous uptime. After normal promotion to main, record the actual
Actions run/build/time and verify schedule/manual dispatch and pause/resume.
Controlled idle before/after evidence remains outstanding. Do not claim an
unexecuted schedule or cold-start comparison was accepted.

From Git Bash or a Linux shell in the repository root, extract and run the exact
step (the locked Python environment already includes PyYAML):

```bash
export HEALTH_URL='https://adaptai-team2-api.onrender.com/api/health'
uv run python -c 'from pathlib import Path; import yaml; print(yaml.load(Path(".github/workflows/keep-alive.yml").read_text(), Loader=yaml.BaseLoader)["jobs"]["health"]["steps"][0]["run"])' | bash
```

Expect `http_status=200 total_seconds=...` and exit code 0. Record the actual
number and source commit; do not substitute a prior observation or call it a
verified cold start without the quiet-window evidence described below.

## Cold-start measurement

The shorter start-up (precompiled bytecode) and the measurement tool
`scripts/measure_cold_start.py` are described in `I4-cold-start.md`.

The earlier I1 idle attempt was inconclusive because other traffic occurred.
Before a new I4 baseline, pause this workflow and close other polling clients,
wait the agreed idle interval, and verify absence of intervening traffic in
application/lifecycle logs. Record first health and visible-user-journey durations
separately. Then resume the probe and compare the same boundaries after an
equivalent no-user-traffic interval, noting that keep-alive traffic now exists.
Do not call the warmed observation a cold start or infer user latency from health
alone. No unattended idle experiment or production load test is launched here.

Rollback: disable the workflow as an operator, then revert its PR if required.
No data migration, secret rotation, paid-plan rollback or application change is
needed. I8 owns real 5/20-user inference and initial visible IDE measurements;
final project measurements wait for I2/I3 integration and the agreed freeze.
