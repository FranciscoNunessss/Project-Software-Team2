# AdaptAI · Real state of the IDE extension (VS Code)

30 Nov 2026 · @José Moura, with Claude (AI agent). Human review pending. Portuguese version: [ide-estado-real-20-nov-2026.md](ide-estado-real-20-nov-2026.md).

WS2 only (the VS Code extension), against the tasks of the plan "What Remains (from 28 Nov 2026)". Each number says where it comes from. What was not verified is written down.

## Summary

1. José Moura's tasks in the plan are **done in code and tested automatically**: E0, E5, the AI change log, L18, UX1 to UX5 and the documentation. E3 and E6 (Plus) were not started. At José Moura's request, the extension also has the **teams** (Team Scope) of the web app now, read only.
2. **Four depend on other people to meet the criterion in full:** E0 needs the endpoint of E0b (WS4); E5 needs an evaluation on the production model; the AI log needs the Architecture Owner to be informed; the "IDE tasks" filter of L18 needs backend support.
3. Extension: **368 tests, 356 pass, 0 fail, 12 skipped** without a backend; those 12 integration tests pass **12 of 12** against a backend in demonstration mode. The 5 page tests in Chromium pass.
4. Backend: **1058 tests** (run after the fixes): 1054 pass and 4 fail on this Windows PC because a SQLite file stays locked (`WinError 32`), in code this work does not change. Lint and format pass. The total coverage of 96% is from the run before the fixes.
5. **None of the changes of 28 to 30 Nov was clicked through in a real VS Code window.** They were tested with the VS Code stand-in, in Chromium and against the backend.
6. The branch `feature/ide-final` was pushed, on top of `develop` (`62a0026`), and [pull request 103](https://github.com/FranciscoNunessss/Project-Software-Team2/pull/103) to `develop` is open, **not reviewed and not merged**.

## 1. Plan tasks and their "Done when"

| Task | State | What exists | What is missing |
| --- | --- | --- | --- |
| E0 · Coach accepted or dismissed | Done on the IDE side | Apply and Dismiss on the Coach diff call `PUT /api/prompt-coach/{analysis_id}/accepted` with `true` or `false`, no text. 404 and 405 are ignored. Tested | The endpoint (E0b, WS4) is not in `develop`, so today the answer is 404. The **Use this text** button of the Coach panel in the page reports nothing (the criterion names the diff) |
| E5 · Coach for code requests | Done, not evaluated | For a code request the Coach checks the expected behaviour, the constraints and an acceptance test. Fixed rules decide what is code; other requests go exactly as before. AI log entry | Evaluation on the production model (needs a key); approval of the plan (G1) |
| AI change log | Done | `docs/ai-change-log.md` with the entries of PR #85 (the project context line included) and of E5 | The Architecture Owner column says "Pending": the owner still has to be informed on the card. Freezing the context line is the Product Owner's declaration |
| L18 · My progress in the IDE | Done, with two backend limits | Three numbers, radar and table of the 7 dimensions, weekly goal, latest pattern, filter, web link, answers for tasks without feedback, disputes in the analysis panel | The backend ignores `?surface=ide`, so the filter says it cannot filter yet. Dimensions, levels and disputes need rubric 2.2, and the active one is 2.0. The goal is shown but changed in the web app. Patterns have no date: the first one to work on is shown |
| UX1 · One side panel | Done | Analyse, Chat and Progress; Profile, LLM config and Shortcuts as secondary tabs. Main flows without the Command Palette. Commands stay; **Open My progress** now opens the tab, and the report as a document opens with **Open as a document** | Check in a real window |
| UX2 · Theme colours | Done | Every colour comes from the VS Code theme; visible borders and focus in high contrast. Seen in Chromium with light, dark and both high contrast themes | Check in a real window |
| UX3 · Walkthrough | Done | Four steps: sign in, first analysis, Coach, My progress; each button runs the command and completes the step | Check in a real window |
| UX4 · Coach hint in the editor | Done | With text selected in a prompt, the status bar says what seems to be missing, from local rules. Nothing is sent | The rules are simple (English and Portuguese) and can be wrong |
| UX5 · Status bar | Done | Level and number of tasks without feedback; a click opens Progress | Check in a real window |
| Docs (Essential) | Done | This report and the Portuguese one, `docs/vscode-extension.md`, the extension README, the user manual on Drive (EXT-12) and panel screenshots | The manual does not embed the screenshots, its Drive title still says 20 Nov, and EXT-09 to EXT-11 were not reviewed in this round |
| Teams in the IDE (asked on 30 Nov, outside the plan; TEAM-01 to TEAM-08) | Done, read only | **Team** tab: organisations and groups, dashboard of 4, 8 or 12 weeks, how the group learns, team goal, comparison of groups, my sharing with the mirror view, and the team goals in Progress | Creating groups, inviting, managing members, switching sharing on, choosing the goal and seeing who shares are done in the web app: the backend does not let the extension's token change teams. Check in a real window. The screens and words are WS3's: tell whoever maintains them |
| E3, E6 (Plus) | Not started | Their base (E1 and E4) exists | Time |

## 2. What was run (30 Nov, on this PC)

| Check | Result |
| --- | --- |
| Extension unit tests (`pnpm test`, VS Code stand-in) | 368: 356 pass, 0 fail, 12 skipped |
| Integration against a demonstration backend on local PostgreSQL | 12 of 12 (the teams one with `ADAPTAI_TEAM_MEMBER_VIEW=true`) |
| Page tests in Chromium (`pnpm test:page`: `page`, `page-layout`, `navigation`, `progress`, `team`) | Pass, with no page errors |
| Backend tests, after the fixes | 1058: 1054 pass and 4 fail (`test_postgres.py`, SQLite import, `WinError 32`), with `ADAPTAI_TEST_DATABASE_URL` set |
| Backend tests with coverage, before the fixes | 1032: 4 fail (`test_postgres.py`, SQLite import, `WinError 32`); the row level security test needs `ADAPTAI_TEST_DATABASE_URL`, which CI sets, and passes with it. Total 96%; the 4 core modules 99% |
| `ruff check` and `ruff format --check` | Pass |
| Removal drill of the optional modules (Coach and chat) | Without the modules: 848 pass, 5 fail, 13 deselected. The 5 failures are the same as in the full run (Windows and the unset variable), none caused by the removal |
| The extension's views against real backend answers (rubric 2.2 forced, synthetic data) | Numbers, radar, goal, pattern and pending tasks are read correctly; a real dispute is answered and the second one refused; `accepted` answers 404 |
| Team tab with the demonstration organisation (`scripts/seed_demo.py`) | List, dashboard, learning and comparison read by the extension's code; the group of 4 shows no numbers. With the token, creating, inviting, sharing and changing the goal answer 401 |

### 2.1 Problems this check found, now fixed

| Problem | Cause | Fix |
| --- | --- | --- |
| After an analysis, the **Analyse** tab showed "Could not display this page" when the Prompt Coach was installed | The Coach card asked for the chat's list of models, which that tab does not have. The tests used a result without the Coach | Fixed, with a page test (commit `4800262`) |
| The radar label "Audience and format" was cut | Drawing area too narrow | Fixed, with a test (commit `4800262`) |
| The progress report as a document could no longer be opened | The command now opens the tab | **Open as a document** button, with a test (commit `19560ac`) |
| The latency report wrote `other` for the new tab and routes | Fixed list not updated | Fixed, with a test (commit `19560ac`) |
| 1 of the 11 integration tests failed | `develop` now lets feedback be changed (L6); the test expected a refusal | Test updated |

The LLM review of PR 103 (30 Nov) found four more problems, fixed after it:

| Problem | Cause | Fix |
| --- | --- | --- |
| The Coach treated requests that are not about code as code (a film script, a text with the word "terror") | Rules too broad, and the capitals of the error type ignored | Rules narrowed, with tests (commit `486dea4`). They are still rules: a code request can be missed |
| The answer to the Coach went as accepted although the text was not replaced, and Apply from an analysis sent nothing | The request did not depend on the result of Apply | Only a real replacement is reported, on both paths (commit `fbf8edb`) |
| A failed request was shown as "no task is waiting" | A failure treated as an empty list | The page says it could not load it, with no count (commit `b2c6f18`) |
| Disputing a passage of several lines failed in Windows files | Different line endings | The passage is found with any line ending (commit `e913ecd`) |

## 3. Panel screenshots

These are the extension's page drawn in **Chromium** with the colours of VS Code's default dark theme; **they are not captures of a VS Code window**. Analyse and Progress use answers of a demonstration backend with synthetic data and rubric 2.2 forced; the chat messages were written for the capture. The Team one is the dashboard of the demonstration organisation (`scripts/seed_demo.py`), read from the backend.

| Analyse | Chat | Progress | Team |
| --- | --- | --- | --- |
| ![Analyse tab](images/ide/panel-analyse.png) | ![Chat tab](images/ide/panel-chat.png) | ![Progress tab](images/ide/panel-progress.png) | ![Team tab, dashboard of a demonstration group](images/ide/panel-team.png) |

## 4. Not proven

* Real VS Code window: the panel, walkthrough, status bar, editor hint and themes were not seen or clicked after these changes. The long self-test (`src/selftest.ts`) was not repeated.
* E5: no real model has received the new Coach prompt yet.
* When the backend requires the Privacy Policy to be accepted (normal in production), the extension accepts nothing: it says to accept it in the web app. The integration tests ran with that requirement off.
* Supabase Auth is still tested only with a stub.
* A colleague's review (G3) and G2 on the published preview were not done.

## 5. Asks to other people

| Who | What |
| --- | --- |
| Ricardo (WS4) | E0b: the `accepted` endpoint. And `?surface=ide` on the progress views, returning `range.surface` |
| Architecture Owner | Be informed of the four AI log entries |
| Holder of the evaluation key | Run the Coach evaluation (E5) on the production model |
| A colleague | G3 review of pull request 103 |

## 6. Branch

* `feature/ide-final`, pushed, [pull request 103](https://github.com/FranciscoNunessss/Project-Software-Team2/pull/103), on top of `origin/develop` `62a0026`, with none of its commits missing when it was opened. PR #85 was already in `develop`.
* In the backend only `prompt_coach.py` and its tests change. No migrations.
* The old branch `feature/ide-ws2` is as it was.

## 7. Method

* Environment: Windows 11, Node 24, Python 3.12, PostgreSQL in Docker, backend started with `.env.example`; synthetic test accounts and data.
* No `.env` file or key was read. Copilot was not used.
* Developer guide: [vscode-extension.md](vscode-extension.md).
