# WS3 Team Scope: week 12 (T0, T1, T2 on mock data, T7)

Owner for week 12: Francisco Velhinho (reassigned on 21 Nov 2026). Source of truth: "AdaptAI Release
Plan: Weeks 12 to 15". Prepared with AI assistance (Claude, Anthropic); human review pending.

| Task | What | Where |
|---|---|---|
| T0 | ADR amending ADR-005: roles, k = 5, consent, subtraction attack, enforcement | `docs/adr/ADR-016-team-scope-individual-visibility-with-consent.md` |
| T1 | Organisations, groups, roles, invites, removal | `backend/migrations/010_team_scope.sql`, `backend/app/teams.py`, Team page |
| T2 | Group dashboard by week, on mock C1/C2 data | `backend/app/team_dashboard.py`, `backend/app/team_data.py`, Team page |
| T7 | Demo seed: 1 organisation, 3 groups, 15 synthetic members, 4 weeks of history | `scripts/seed_demo.py` |

## Assumptions (to confirm)

- **k = 5** minimum contributors per week (the value in ADR-005 lives in Drive; adjust one constant,
  `MIN_GROUP_SIZE`).
- **Enforcement in the application, deny-all RLS in the database** (ADR-016 rule 8), instead of the
  plan's "Supabase RLS policies" per role. The Architecture Owner must accept it.
- **D1 (client):** aggregates only until the client confirms; T3 (W13) adds the consent view.
- **Mock data** until the WS1 gateway (C1) and WS4 events (C2) exist; the API says `"source": "mock"`
  and the page shows a "Demo data" note. Costs in EUR use a fixed demo rate (0.92 per USD).

## T1 Organisations, groups, roles and membership

**Objective.** Admins build teams; managers run groups; members belong to them; nobody reads outside
their role.

**Requirements.** Roles admin (organisation), manager and member (group); a manager can manage
several groups. Admins create and delete groups, create invite links (role, optional email, 1 to 30
days, shown once, stored as a hash), revoke invites, list and remove members. Anyone can leave a group.
Writes need the browser session (no API token). Outsiders get 404 (cannot tell a group exists).
Removing a member takes them out of every new aggregate. Account deletion cascades.

**Scenarios and tests** (`backend/tests/test_teams.py`):

| Given / When / Then | Test |
|---|---|
| Admin lists members and removes one; they leave the list | `test_admin_creates_groups_lists_members_and_removes_them` |
| Manager opens the dashboard; cannot list members, invite, remove or create groups | `test_manager_sees_the_dashboard_but_not_the_member_list_and_cannot_change_the_team` |
| Member sees the group's name only; no dashboard, no members, no size | `test_member_sees_only_their_group_name_and_no_team_data` |
| Outsider gets 404 everywhere and an empty list | `test_outsider_cannot_tell_the_group_exists` |
| A manager of two groups (limit case) | `test_a_manager_can_manage_several_groups` |
| Used, revoked or made-up invite: one answer (abuse) | `test_an_invite_works_once_and_a_used_revoked_or_unknown_link_gives_one_answer` |
| Invite bound to an email refused to someone else | `test_an_invite_bound_to_an_email_is_refused_to_anyone_else` |
| Invite token stored only as a hash (privacy) | `test_the_invite_token_is_stored_only_as_a_hash` |
| A member leaves; cannot remove others | `test_a_member_can_leave_and_cannot_remove_others` |
| Account deletion removes memberships (privacy) | `test_deleting_an_account_removes_its_memberships` |
| A leaked IDE token cannot change a team (abuse) | `test_team_writes_need_the_browser_session_not_an_api_token` |
| Duplicate or blank group names (error) | `test_group_names_are_unique_per_organisation_and_trimmed` |

Quota exhausted: not applicable (no LLM call).

## T2 Group dashboard (mock data in W12, real data in W13)

**Objective.** A manager sees tokens, estimated cost and performance of a group by week, with trend,
without anyone being singled out.

**Requirements.** Per group and period (4, 8 or 12 weeks): tokens in and out, estimated cost labelled
"Estimated at catalog prices of <date>", resolved rate, recommendation acceptance, over- and under-sizing,
per week and in total. A week with fewer than k contributors shows "not enough members"; a group with
fewer than k members shows nothing. Members count only from the first full week after joining. Totals
add only the weeks shown. Admin and managers only.

**Scenarios and tests** (`backend/tests/test_team_dashboard.py`):

| Given / When / Then | Test |
|---|---|
| Five contributors in a week: tokens, cost, rates | `test_a_week_with_enough_contributors_shows_tokens_cost_and_rates` |
| Group of 4 (limit): no numbers | `test_a_group_below_the_minimum_size_shows_not_enough_members` |
| Big group, one active person: week hidden (privacy) | `test_a_week_with_fewer_than_five_contributors_is_hidden_even_in_a_big_group` |
| Totals cannot reveal a hidden week (subtraction) | `test_totals_add_up_only_the_weeks_shown_so_a_hidden_week_cannot_be_recovered` |
| Late joiner not in the week they joined | `test_a_member_counts_only_from_the_first_full_week_after_joining` |
| Removed member in no aggregate | `test_a_removed_member_is_in_no_aggregate` |
| Mock records follow C1, no text | `test_mock_records_follow_contract_c1_and_carry_no_text` |
| Totals reconcile with the C1 records (API, database) | `test_dashboard_totals_reconcile_with_the_c1_records_of_the_source` |
| More than 12 weeks refused (error) | `test_the_dashboard_rejects_more_than_twelve_weeks` |
| Role checks on the dashboard | in `test_teams.py` (manager 200, member 403, outsider 404) |

Not done in W12: frozen weekly snapshots (ADR-016 rule 7) need real records (W13); the page load
target from WS1 I1 is not measured yet.

## T7 Demo seed data

**Objective.** A believable team to demo and test against, never on production.

**Requirements.** Runs only with `ADAPTAI_ENVIRONMENT` = preview, demo or local and `--yes`. Needs an
existing account as admin (`--admin-email`). Creates 1 organisation (marked demo), groups Engineering
(6), Support (5) and Interns (4, below k on purpose), 15 synthetic members with `.invalid` emails and
unusable passwords, one late joiner. `--export DIR` writes 4 weeks of C1/C2 JSONL. `--reset` removes
only the demo organisation and the synthetic members.

**Scenarios and tests** (`backend/tests/test_seed_demo.py`): refuses without preview/demo/local
(`test_the_seed_refuses_to_run_without_a_preview_or_demo_environment`); the planned team
(`test_the_plan_has_three_groups_fifteen_members_and_one_group_below_the_minimum`); seed, export and
reset touch only the demo (`test_seed_then_reset_creates_and_removes_only_the_demo`).

## How to test by hand (G2)

```bash
ADAPTAI_ENVIRONMENT=local python scripts/seed_demo.py --admin-email <your account> --yes
```

Then open **Team** in the sidebar: Engineering and Support show the dashboard with demo data, Interns
says "not enough members". Create an invite link, open it in another browser signed in as another
account, and check the roles above.

# WS3 after week 12: T1b, T3 and T4

Prepared with AI assistance (Claude, Anthropic); human review pending.

## T1b Admin policy for pause and start over (WS4 L17)

An organisation admin switches each control on or off (`PUT /api/organisations/{id}/learning-policy`,
browser session only). Both are on by default. A person is under the policy of every organisation in
whose groups they are, and the strictest wins; leaving every group ends it. While pausing is off, a
pause chosen earlier does not apply (new tasks count) and comes back if pausing is allowed again.
Turning learning back on is always possible. Tests: `backend/tests/test_team_policy.py`.

## T3 Member view with consent (ADR-016 rules 4 to 6)

Off unless `ADAPTAI_TEAM_MEMBER_VIEW=true`: ADR-016 is still Proposed and keeps the individual view
behind a flag until the client confirms (D1). A member opts in per group from **Team, Sharing** and
can revoke at any time; leaving the group removes the consent. Managers and admins of that group then
see the member's levels, radar and patterns (all from the WS4 engine, levels without hysteresis); the
member sees the same body on their own screen. No task, text or single result. Members who did not
opt in are not listed. Tests: `backend/tests/test_team_consent.py`, `e2e/team.spec.ts`.

## T4 Multi-group overview

`GET /api/teams/overview?weeks=4|8|12` gives every group the caller runs on the dashboard's totals,
each under the minimum size. Tests: `backend/tests/test_team_overview.py`.

Known limit, also true of the single dashboards: two groups that differ by one person can be
subtracted from each other. ADR-016 does not cover overlapping groups; to be decided.

## Migration

`015_team_policy_consent.sql`. 014 is left for the WS4 migration (`analyses.surface`, `coach_uses`).

## Not done yet

T2 on stored data, TL1 to TL5 and the web/IDE split: see the next section.
M5 to M7 run after the AI freeze. T5 (Plus) is done and T6 (Plus) is described, see their sections below.

# WS3: T2 on stored data, TL1 to TL5 and the web/IDE split

Works on what is in develop. Without rubric-2.2 active there are no request-quality scores, so the
radar, the level distribution, the "leaves out" patterns, the clearly-framed rate and the "state
your ..." goals show "not assessed yet"; the rest uses choices and feedback. Follow-ups, none of
them blocking:

| When | Then do |
|---|---|
| WS4 decides on TL0 and TL0b | Keep `app.team_learning`, or swap `group_learning` and `stored_events` for WS4's |
| WS4 E0b (migration 014) merges | Nothing: `analyses.surface` and `coach_uses.accepted` are read once they exist; check the names |
| WS1 I2 (C1 records) merges | Done: see "T2 tokens and cost from the I2 ledger" below |
| Later | Frozen weekly snapshots (ADR-016 rule 7) |

`017_team_goals.sql` leaves 016 free for the privacy migration (P2).

Built: real organisations read tasks, choices, feedback and request quality from stored data, each
figure needing 5 people; `GET /api/groups/{id}/learning` (radar medians and trend, level
distribution, pattern shares with the Educator card, feedback response rate, Coach adoption);
team goal (`/api/groups/{id}/goal`, `/api/progress/team-goals`, migration 017).
Demo: `scripts/seed_demo.py` also stores 12 analysed tasks per synthetic member (scores, choice,
feedback; no text) over the last 4 closed weeks, so Engineering and Support show the learning panels
and Interns does not. Tests: `backend/tests/test_team_learning.py`, `backend/tests/test_seed_demo.py`,
`e2e/team-learning.spec.ts` (seeds the demo into the e2e schema, `E2E_SCHEMA`).

# WS3 T5 (Plus): CSV export of the group dashboard

Prepared with AI assistance (Claude, Anthropic); human review pending.

`GET /api/groups/{id}/dashboard.csv?weeks=4|8|12` returns the dashboard of that group and period as
`text/csv` (UTF-8, `\r\n` lines, `Cache-Control: no-store`). The **Export CSV** button on the group
dashboard downloads it. The file name carries the group and the dates, e.g.
`adaptai-engineering-2026-11-16-to-2026-12-06.csv` (ASCII `filename`, plus the exact name in
`filename*`).

Same rules as the dashboard, because the route reuses it (`app.team_export` only writes the body):

- Only managers of the group and organisation admins (member 403, outsider 404).
- One row per week, then one `total` row. A week with fewer than 5 contributors keeps its row with
  `enough_members` false and empty figures; a figure that needs 5 people of its own is empty too.
  A group below 5 members gets no number and no total. The total adds only the weeks shown.
- Aggregates only: no member, email, task or request text. The group name is only in the file name.

Columns: `week_start, week_end, row (week | open week | total), enough_members, calls, tokens_in,
tokens_out, est_cost_eur, tasks, acceptance_rate, over_sized_rate, under_sized_rate, feedback,
resolved_rate, partly_rate, clear_rate, web_tasks, ide_tasks, source, usage_source,
price_catalog_date`. Rates are percentages; `est_cost_eur` is estimated at catalog prices of
`price_catalog_date`.

Tests: `backend/tests/test_team_export.py` (shape, hidden weeks, group below 5, file name, roles,
same figures as the dashboard, no text or member in the file, 12-week limit, CORS exposes the file
name) and `e2e/team.spec.ts` (the button downloads the file; a member gets 403).

# WS3: T2 tokens and cost from the I2 ledger

The I2 ledger (`llm_calls`, migration 018, #114) is anonymous on purpose, so on its own it cannot
say which group a call belongs to. Migration `021_llm_call_owners.sql` adds a separate table with,
per call, the user, `web` or `ide` and the feature (`analysis`, `coach`, `educator`, `chat`,
`dispute`, `evaluation`, `other`). Ids and codes only, never text; the ledger itself is unchanged.

How a call gets its owner: `app.llm_owner.OwnerMiddleware` opens a holder for each HTTP request,
with the feature taken from the path; `current_user` fills in the user and the surface (a personal
API token is the IDE, as in E0b); `llm_runtime.Attempt` writes the owner with the ledger's first
row, in the same transaction. Calls outside a signed-in request (scheduled jobs, evaluation
scripts) have no owner and count for no group. Clearing the history deletes the user's owner
rows; deleting the account deletes them through the foreign key. The ledger rows stay, anonymous.

`app.team_usage.StoredUsage` turns owned calls into C1 records for the dashboard: provider-reported
tokens (a missing count is 0, never estimated, and `usage_status` says so), estimated cost from the
active catalogue (alias price, else card price; free and local models cost 0; a model not in the
catalogue costs 0 and is marked `priced: false`), converted at 0.92 EUR per USD as before. Real
organisations now answer `"usage_source": "stored"` and the "demo numbers" note disappears; demo
organisations stay synthetic. Weeks before this change have no owners, so they show 0 tokens.

Before merging: the Architecture Owner accepts the new stored data (it links calls to users, which
I2 avoided), and the privacy policy (P1, ADR-005) mentions that usage is counted per person for the
group figures. Tests: `backend/tests/test_team_usage.py`.

# WS3 T6 (Plus): group budget alerts

Prepared with AI assistance (Claude, Anthropic); human review pending.

**Objective.** A manager keeps a group's monthly AI spend in check and is told on the Team page when
it gets close to the limit or goes over.

**Requirements.** A manager of the group or an admin of its organisation sets a monthly budget in
estimated cost (EUR, the dashboard's currency) and/or tokens, with a warning threshold (80% by
default, 1 to 100) (`PUT /api/groups/{id}/budget`, browser session only; `DELETE` removes it). The
group dashboard shows the calendar month's spend against each limit and a state: within budget, near
the budget (at or past the threshold), over budget (past the limit). The month resets on the 1st
(UTC). `GET /api/teams/budget-alerts` lists the groups the caller runs that are near or over; the
Team page shows them as notices. No email: AdaptAI has no notification channel.

**Privacy (ADR-016).** Group totals only, and nothing at all, not even the state, unless at least
k = 5 members used AdaptAI that month. A member's records count from the first full week after they
joined; removed members leave the spend. Members and outsiders cannot read or set a budget (403/404).
The table `group_budgets` (migration `020_group_budgets.sql`) holds the group id and numbers only;
the spend is not stored.

**Data source.** Spend is read from the same usage sources as the dashboard
(`app.state.team_usage_sources`, set by `install_team_dashboard`), chosen per organisation: a demo
organisation reads the synthetic `MockSource`; any other reads the stored C1 records
(`app.team_usage.StoredUsage`, T2, migration 021), so a real group never gets a state or an alert
from synthetic numbers. A real group with no owned calls this month shows no spend. Code: `backend/app/team_budget.py`,
`frontend/src/TeamBudget.tsx`.

**Scenarios and tests** (`backend/tests/test_team_budget.py`):

| Given / When / Then | Test |
|---|---|
| 79.99% ok, 80% warning, 100% warning, past 100% over | `test_the_state_is_ok_below_the_threshold_warning_from_it_and_over_past_the_budget` |
| Cost and token limits: the worst decides; custom threshold | `test_the_worst_of_the_cost_and_token_limits_decides_and_the_threshold_is_configurable` |
| Month boundaries: 1st at 00:00, last month, future, new year | `test_the_month_starts_on_the_first_and_ignores_last_month_and_the_future`, `test_a_new_month_starts_from_zero` |
| Late joiner counts from the first full week | `test_a_member_counts_only_from_the_first_full_week_after_joining` |
| Fewer than 5 contributors: no spend, no state, no alert (privacy) | `test_fewer_than_k_contributors_in_the_month_give_no_figure`, `test_with_fewer_than_five_people_using_adaptai_nothing_is_shown_not_even_the_alert` |
| No budget set: state "none", no alert | `test_without_a_budget_there_is_no_state_and_no_alert` |
| Manager sets a budget and sees spend; default 80% | `test_a_manager_sets_a_budget_and_sees_spend_against_it`, `test_the_default_threshold_is_80_percent` |
| Alert appears at the threshold and when over | `test_managers_get_an_alert_on_the_team_page_when_the_threshold_or_budget_is_crossed` |
| Removed member leaves the spend | `test_a_removed_member_leaves_the_spend` |
| Roles: manager/admin yes, member 403, outsider 404 | `test_only_managers_and_admins_read_or_set_a_budget` |
| API token cannot change a budget (abuse) | `test_a_budget_change_needs_the_browser_session_not_an_api_token` |
| Invalid values and extra text fields refused (error) | `test_invalid_budgets_are_refused` |
| Numbers only in the table; cascade on group deletion | `test_the_budget_table_holds_numbers_only`, `test_deleting_the_group_deletes_its_budget` |
| In the browser: set, over-budget state and meters, Team page notice, remove; Interns shows no spend | `e2e/team-budget.spec.ts` |

Quota exhausted: not applicable (no LLM call).

**Open points.** The plan says USD; the dashboard and the usage records give estimated cost in EUR,
so the budget is in EUR to compare like with like. Two groups that differ by one person can still be
subtracted from each other (same known limit as T4).
