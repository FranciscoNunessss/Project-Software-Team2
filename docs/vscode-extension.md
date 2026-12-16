# VS Code extension: developer guide

Written on 10 November 2026, last updated on 30 November 2026. How the extension in
`vscode-extension/` is built, how to run and test it, and the rules to follow when adding to it. The
decision is in [ADR-013](adr/ADR-013-vscode-extension.md) (proposed, waiting for the Architecture
Owner). What is still missing is in the [backlog](vscode-extension-backlog.md). Where each task
stands, with its evidence, is in the [state report](ide-real-state-30-nov-2026.md) (Portuguese:
[estado real](ide-estado-real-20-nov-2026.md)).

Prepared with AI assistance (Claude, Anthropic); human review pending.

## Goal

The extension replaces the web app for people who work in VS Code: every function of the app runs
inside the editor, and the web app does not have to be open. The **backend stays the only
authority** for analysis, recommendation, chat, evaluations and retention. The extension has no
model and no rules of its own: it sends the same requests as the app and shows what comes back.

It needs a running backend (`adaptai.backendUrl`, default `https://adaptai-team2-api.onrender.com`, the deployed app). The
extension neither bundles nor starts one. To work against a backend on this machine, set
`adaptai.backendUrl` to `http://127.0.0.1:8000` (CFG-03).

## Architecture

| Layer | Files in `vscode-extension/src/` | Responsibility |
| --- | --- | --- |
| Entry point | `extension.ts` | Creates the services, registers the view, the commands, the status bar and the chat participant |
| Page (the UI) | `dashboard.ts` | The AdaptAI side-bar page: layout, dialogs, every screen, and the handler for each message the page can send |
| Services | `analyse.ts`, `chat.ts`, `models.ts`, `profile.ts`, `progress.ts` | One class per area of the app. They call the backend and own the rules of the flow (consent, secrets, retry, cancel) |
| Backend client | `backend.ts` | The only code that talks to the network: credentials, token and cookie bound to an origin, SSE stream, password session for tokens |
| Pure logic | `core.ts`, `format.ts`, `sse.ts`, `api.ts`, `progress.ts` (renderer) | Address policy, request building, error texts, Markdown rendering, SSE parser, API types. No `vscode` import, so they are tested without VS Code |
| Editor surfaces | `analyse.ts`, `statusbar.ts`, `hints.ts` | Commands on a selection, CodeLens, diff editor for the Coach, the status bar item (connection, level, tasks without feedback), the prompt hint (local rules only) |
| My progress | `learning.ts` | Pure logic of the Learning views in the IDE: level and dimension names, the three numbers, the radar rows, the goal, the pattern sentence, the refusals of a dispute |
| Team | `team.ts` | The Team tab: reads the team routes (GET only, groups of the person's own list) and turns them into the web app's words. The token cannot change a team |
| Walkthrough | `package.json` (`walkthroughs`), `media/walkthrough/` | Four welcome steps, each completed by its command |
| Helpers of the page | `models.ts`, `profile.ts` | Plain helpers the page uses (`PROVIDERS`, `CAPABILITIES`, `describeEvaluation`, `consentText`, `CONSENT`) and the progress report. The side-bar tree classes were deleted (IDE-12); the flows they had are tested through the page in `test/dashboard-models.test.js` |

### How a click becomes a backend call

```
page (dashboard.ts, HTML in a template literal)
  └─ postMessage({type, ...})          only types listed in Dashboard.handle() are accepted
       └─ Dashboard.handle()           opens a dialog in the page when a form or consent is needed
            └─ service or backend.api  /api/... through backend.call(), which applies the address policy
                 └─ answer → toast in the page, then Dashboard.reload() redraws the current screen
```

* **One view.** The page is a `WebviewViewProvider` registered as `adaptai.home` in the AdaptAI
  side bar. It keeps its state when hidden (`retainContextWhenHidden`).
* **Screens.** Three main tabs and four secondary ones. **Analyse** (id `analysis`: a request typed or
  taken from the selection, file or clipboard, the Coach on the selection, and the result). **Chat** (id
  `analyse`, kept from when it was called Assistant: the web app's layout, with the chat and the composer on
  one screen, the model picker, the Prompt Coach bubble, Analyse and Send, and the analysis panel docked
  beside the chat on wide screens or as a bottom sheet in a narrow bar). **Progress** (the figures of the
  Learning plan first: three numbers, radar and table, weekly goal, latest pattern, tasks without feedback;
  then, folded under "More figures", charts in inline SVG, outcomes, learning, patterns, pending choices,
  sessions, export and the report as a document). **Team** (read only: list, group dashboard and learning,
  comparison, sharing; see TEAM-01 to TEAM-08), Profile, LLM config, Shortcuts. Each has a
  branch in `tabContent()` of `dashboard.ts` that fetches plain data and a `...Tab(d)` function in the page
  script that draws it. The Analyse tab fetches nothing of its own: it shows the same analysis state as the
  chat, so it must not depend on the chat's list of models.
* **Dialogs.** `Dashboard.ask(spec)` shows a modal in the page and returns the values (or
  `undefined` when cancelled). Field types: `text`, `password`, `textarea`, `select`, `checkbox`,
  `cards`; also a searchable `list`, `reveal` (show a secret once, with Copy) and `extra`
  buttons. `confirm()` is the yes/no form; `toast()` is the message in the corner. With no page
  (tests) `ask` returns `undefined`, so a flow that needs consent does nothing.
* **Streaming chat.** `ChatService.send` writes to a `Sink`; the page's sink posts `delta`
  messages that grow a bubble. When the stream ends the page reloads the saved messages.
* **Password session.** A token cannot manage tokens (backend rule). `Backend.startManaging`
  confirms the password for 10 minutes, in memory only, and `tokenApi` is limited to `/api/tokens`.

## Same words and layout as the web app

The Chat tab is the web app's chat screen (`ChatScreen.tsx`): messages above, the composer below (text box with the Prompt Coach bubble, the model picker, the counter, the recommended model, **Analyse** and **Send**), and `AnalysisDrawer.tsx` as the analysis panel with **Send this message** in its footer. **Analyse** runs inside the chat's own session, so the next message carries the analysis. The model picker sets the chat model like the web picker does (Auto, your models, the project's models, each with its evaluation status); for an OpenRouter model a second button opens the live catalogue.

The analysis cards of the page use the web app's words, in the web app's order (`AnalysisDrawer.tsx`,
`AnalysisResult.tsx`, `TipsCard.tsx`, `AnalysisChanges.tsx`), and the error texts are the web app's
(`errorMessages` in `frontend/src/api.ts`). `richResult()` in `dashboard.ts` turns an analysis into plain
data for the cards; `test/rich.test.js` checks it against a real answer of develop
(`test/fixtures/develop-lmstudio-analysis.json`). To check it again after a change of the web app: run
develop and the branch on the same backend, analyse the same task in both, and compare the text. A
recommendation that names "Illustrative balanced model" is the backend's rule, not a bug of the page:
it appears only while none of the user's models is classified (`recommendation.py`, `recommend`). A model
is classified after its evaluation (a local LM Studio model takes about 8 minutes) or when it has public
levels, so the backend that serves the extension must run with the evaluation worker on.

## Using the Supabase database

Decided on 13 November 2026, when the team's Supabase project became the database to use. Local
Docker PostgreSQL still works and is the fallback when there is no network.

| Use | Database | Schema | Auth mode | Backend address in the extension |
|---|---|---|---|---|
| Development and the automated tests | Supabase PostgreSQL, Session pooler | `ide_dev` | `local` | `http://127.0.0.1:8000` |
| Acceptance of the cloud login | Supabase PostgreSQL, Session pooler | `ide_dev` | `supabase` | `http://127.0.0.1:8000` |
| The deployed app | Supabase PostgreSQL (Render) | `adaptai` | `supabase` | `https://adaptai-team2-api.onrender.com` |

**Why a schema of its own.** The backend applies the migrations to the schema it is pointed at when
it starts. Pointing a development backend at `adaptai` would create `api_tokens` (migration 008) in
the deployed app's data before the token module is reviewed, and the tests would leave accounts,
tokens, chats and model evaluations there. A schema of its own in the same project uses the real
Supabase PostgreSQL (the same server, pooler, TLS and limits as production) and keeps the deployed
data untouched; it can be dropped at any time. The Free plan's 500 MB and connection limit are
shared, so the evaluation worker (40 requests per model) is the main thing to keep an eye on.

**Why `local` auth for the tests.** The tests register a fresh account each run. In `supabase` mode
that would create real Supabase Auth users and send confirmation emails (email confirmation is on
in the project). `local` mode keeps the accounts in `ide_dev` only. The `supabase` mode is checked
separately by a person with their own account: sign in to the web app, create a token in Profile and
paste it in the extension. No account password goes into a file or a script, because the same Auth
serves the public site.

**How the extension signs in.** In `local` mode the extension registers and signs in with the
password, as before. In `supabase` mode the password is checked by Supabase, so the extension asks
for a token (IDE-06): sign in to the web app (local in Supabase mode, or
`https://adaptai-team2.netlify.app` once the deployed backend has the token module), create a token
in Profile, and paste it in the extension.

**Set up.** The settings are in `.env.supabase` at the repository root (ignored by git, like every
`.env.*`). Fill in `ADAPTAI_DATABASE_URL` (Supabase > Connect > Session pooler, with the password and
`?sslmode=require`), then:

```bash
python -m uv run --env-file .env.supabase python -m uvicorn app.main:create_app --factory --app-dir backend --host 127.0.0.1 --port 8000
```

```bash
cd vscode-extension && ADAPTAI_TEST_BACKEND=http://127.0.0.1:8000 pnpm test
```

**Evidence, 14 November 2026.** A backend from this branch (rebased on `main` `8d0c92b`) ran against the team's Supabase through the Session pooler (eu-west-1) with `ADAPTAI_DATABASE_SCHEMA=ide_dev`: the migrations created `ide_dev` (21 tables, including `api_tokens`) and the extension's 141 tests passed against it, the 11 integration tests included. A read-only comparison of `adaptai` before and after showed the same 20 tables, the same row counts in every table and no `api_tokens`: the deployed app's data was not touched.

**What the deploy needs** (not done here): the token pull requests merged into `main`, the CI
deploy to Render and Netlify, and then `adaptai.backendUrl` set to the Render address. The Netlify
address is the web app, not the API.

## Using your own LM Studio with a hosted backend (the relay)

A hosted backend (Render) cannot call the LM Studio on your computer: its `localhost` is the server.
The relay turns the connection around ([ADR-015](adr/ADR-015-relay-for-models-on-the-users-machine.md)).
While you are signed in and have a model set to run on your computer, the extension keeps a request
open on the backend; when the backend needs that model it sends the request down that connection, the
extension runs it on your LM Studio and sends the answer back. Nothing of your computer is opened to the
internet, and a request is only ever given to the extension of the account that made it.

**Use it**

1. Start the LM Studio server (Developer tab) with a model loaded.
2. In the extension: **LLM config > Add a model > LM Studio**, and in **Where it runs** choose **On this
   computer, through this extension** (it is the default when the backend address is not this machine).
3. The status bar shows **LM Studio relay** while it is connected; the LLM config screen says
   "Connected: your LM Studio answers requests from the backend". Pick that model in the Assistant.

The address of LM Studio is the setting `adaptai.relay.lmStudioUrl` (default `http://127.0.0.1:1234`);
it must be this computer. Every other model (Groq, OpenRouter, OpenAI, Claude) keeps working without the
extension. If the extension is closed, a request to the model on your computer fails with "Your model on
this computer is not available" and nothing else is affected.

**What a backend needs:** migration `009_llm_config_execution` (a column on `llm_configs`), the module
`backend/app/relay.py`, and the extension's personal token or session to ask for requests. A backend
without it answers 404 on `/api/relay/next` and the extension says "This backend has no relay yet".

**Check it without a hosted backend.** Start the backend with a dead LM Studio address, so it cannot reach
the model itself, and use the model through the extension:

```bash
ADAPTAI_LMSTUDIO_BASE_URL=http://127.0.0.1:9/v1 ADAPTAI_EVALUATIONS_WORKER=false \
  python -m uv run --env-file .env.supabase python -m uvicorn app.main:create_app --factory --app-dir backend --host 127.0.0.1 --port 8033
```

A model set to run on the server fails ("LM Studio could not be reached"); the same model set to run on
this computer answers. An older backend refuses a schema that has migration 009, so use a schema of its
own (`ide_dev`) and never `adaptai` until the migration is approved.

## Security rules (do not weaken)

These are tested in `test/security.test.js` and `test/dashboard.test.js`.

| # | Rule |
| --- | --- |
| 1 | `http://` only for `localhost`, `127.0.0.1`, `::1`; otherwise `https://`. No user name, password, query or fragment in the address |
| 2 | URLs are built only from an `/api/` path on the configured backend (`buildApiUrl`). Never concatenate a URL from page data |
| 3 | Redirects are never followed. Only content headers are forwarded |
| 4 | The token is stored in `SecretStorage` with the origin that issued it and is sent to no other origin |
| 5 | The page may only send the message types in `Dashboard.handle()`. Every id from the page is looked up in data the extension already holds (`cache`, `results`); an unknown id does nothing. Commands from the page come from a fixed list (`RESULT_ACTIONS`, `RUNNABLE`) |
| 6 | The page draws backend text with `textContent` only, never `innerHTML`. The Content-Security-Policy allows scripts and styles with a nonce and nothing remote |
| 7 | Text leaves the editor only when the user runs an action. A model outside the machine needs the confirmation that names the host, the model and the size. A whole file always asks. Secret-looking text and files such as `.env` are never sent without the warning |
| 8 | Every switch that sends or stores more text, and every paid evaluation, has its own dialog (what is sent, cost, ceiling; an unknown price asks twice) |
| 9 | No telemetry. No password or token is written to a file or a log |

## Run, test, package

### Local latency capture

WS1 I1: reuse this opt-in capture under the [measurement protocol](ws1/I1-implementation-plan.md).
Its extension-host API/stream/reload timings are not GPU paint or visible webview-load
measurements. Do not label them as production inference or browser first-text timings.
The WS1 importer accepts only its documented enum/numeric record shape; the native
extension export requires a reviewed conversion and must not be passed through as raw data.

Run **AdaptAI: Start local latency capture** in the Command Palette. Capture is off by default
and resets on every start. It keeps the most recent 1,000 completed timings in memory and
writes timing metadata to the local **AdaptAI Latency** log output channel. Nothing is uploaded.
Run **Show latency report** to open a JSON document, and **Stop latency capture** when finished.
VS Code retains the local output log according to its normal log lifecycle; stopping capture
does not remove records already written. Capture also stops when the extension is disposed.

The report also has a `startup` block (I8): the first opening after activation, measured once
and always, in memory only, because a capture cannot be started before the extension is
active. It holds milliseconds from activation to the end of activation, the panel being
created, the page being ready and the first content, plus the tab and `ok` / `signedOut` /
`error`. Nothing else and nothing is written to the log. See `docs/ws1/I8-production-latency.md`.

The only recorded fields are sequence, milliseconds since capture started, phase, endpoint
template, HTTP method/status when available, duration and success/error/cancellation. Query
strings and resource identifiers are removed; unknown endpoints become `other`. Bodies,
headers, credentials, model answers, email addresses and exception messages are never recorded.
The capture does not change consent, model selection, caching or request ordering.

Measure five repetitions after warming the API, using the same account, model and synthetic
prompt, as in `cloud-setup.md`. Record rate limits and failures separately from successful runs.
Do not include the first wake-up request in warm latency statistics.

For an idle-hosting experiment, hiding the panel is insufficient: the extension's
status bar checks the backend every sixty seconds while its host is active.
Close participating VS Code windows and web clients before the agreed quiet
interval; do not poll health during that interval. Capture the first request
afterwards separately and state whether other users' traffic could be excluded.
The [24 November I1 host capture](ws1/I1-ide-host-2026-11-24.json) contains
successful API/reload timings, but no valid visible initial-load result; native
window geometry problems made those UI timings unusable.

* `api`: request through complete JSON response consumption, including network time. Authentication
  and status probes that call `Backend.call` directly are not individual `api` samples.
* `firstText`: from starting the chat stream request to its first non-empty text delta. Metadata
  and empty deltas do not count. No sample is emitted if there is no text. This excludes model
  discovery, consent and chat creation before the request, and the webview's paint time.
* `stream`: stream lifetime through completion, failure, Stop or consumer cancellation. An SSE
  error counts as a failure even with HTTP 200. This overlaps `firstText`; do not add them.
* `reload`: time to check status, load the active tab and enqueue its update to the webview.
  This includes the health/auth probes, but excludes painting. It overlaps its child API requests.

Use `sequence` and `startedMs` to recognise concurrent reloads and repeated endpoints. Compare
panel loading, the `/api/analyze` request, `firstText` and stream completion separately; the
analysis result's `latency_ms` is a backend measurement and is not click-to-visible latency.

### Panel latency improvements (18 November 2026)

Panel reads run in parallel with a shared limit of three operations. Connection checks now
run separately through the status bar, outside the navigation path. Other extension activity,
such as the relay or model calls, is separate. Concurrent reloads of the same view share one promise;
tab/session changes cancel queued reads and obsolete responses cannot update the page or
the models action cache. A refresh after a mutation explicitly replaces an older reload.

Analyse and Coach publish local busy state immediately, without first loading the panel.
Analysis events during these actions publish the local result instead of reloading models.
After analysis/chat completion, only the chat list and selected transcript are refreshed.
The webview merges these partial updates and preserves live text while streaming. A partial
refresh failure shows a message and keeps the existing reply. Typing updates the Analyse/Send
buttons immediately; a background refresh is no longer needed to enable them.

Controlled before/after comparison, five repetitions per case with each synthetic request
delayed by 100 ms, against the previously installed instrumented build:

| Case | Before median | After median |
| --- | --- | --- |
| Assistant, no selected chat | 527 ms | 213 ms |
| Assistant, selected chat | 644 ms | 322 ms |
| My Progress | 1066 ms | 418 ms |
| Models | 532 ms | 215 ms |
| Profile | 650 ms | 211 ms |
| Panel work around analysis, excluding model time | 1079 ms | 106 ms |
| Panel work after chat, no selected chat | 529 ms | 103 ms |

Analysis starts in under 1 ms in this controlled test, instead of waiting about 534 ms for
the panel. Three overlapping Assistant reloads make five requests instead of fifteen. These
figures isolate client orchestration, not production latency or model inference. Real warm
authenticated measurements and the developer's G2 acceptance are still required.

Regression cases are in `test/dashboard-latency.test.js`: immediate analysis, bounded parallel
reads, partial failures, shared reloads, obsolete tabs/models/session/backend responses,
targeted chat refresh and errors, new actions overtaking an older conversation refresh, and
forced refresh after a mutation. Existing consent and model-selection tests still apply.
Run `pnpm test:page` after installing the existing `e2e` Playwright dependencies and Chromium
to verify the generated webview script, input/busy state, draft preservation, uninterrupted
streaming, final transcript replacement and ignored signed-out patches in a real browser.

### Immediate tab navigation and a 15-second memory cache

Selecting a previously visited tab immediately restores its last content and scroll position.
The webview keeps one in-memory snapshot per tab so navigation does not flash “Loading…” while
waiting for the extension host. The host supplies its snapshot without API calls if it is under
15 seconds old. An expired snapshot remains visible with “Updating…” while it is revalidated.
A tab without any data still shows its loading state. If revalidation fails, the old content
remains with a visible error and Retry; its age is not renewed.

Snapshots live only in memory, at most one per tab in the host and the webview. They are cleared
on session or backend changes, disposal, explicit refresh and backend mutations. The Assistant's
selected conversation and chat model form part of the host cache key. Analysis/chat completion
marks Progress and Profile stale without deleting their last data; Models keeps its normal TTL.
Finishing a response on another tab refreshes that tab without changing the user's destination.
A 401/rejected token clears cached pages and shows sign-in. Token-management pages while unlocked
bypass both caches. No migrations, prompts, provider settings or persistent cache files were added.

**New chat** is one local action: clear the selected conversation and draft, reuse the loaded
model metadata, then display the empty composer. A fresh model snapshot needs no network requests.
The first reply saves the new chat id with the Assistant snapshot, so returning to it does not
reload the model catalogue. A response continues while visiting other tabs; its partial text and
final transcript are retained. Starting or opening another chat while a task is running asks the
user to stop it or wait first, preventing the live response from appearing in another conversation.
Send resets the character counter and local prompt hints immediately. Completed evaluations
read the backend's nested `level` and `below_level_1` fields instead of printing object strings.

The navigation fixes were approved in the development conversation on 20 November 2026 after
the developer reproduced them with the updated extension. Changes are limited to extension UI
state, display types, command wiring, tests and these guides. `test/dashboard-navigation.test.js`
covers post-message revalidation, first-chat snapshots, local New chat, running-task guards,
obsolete reads and refresh failures. `test/navigation.browser.cjs` covers immediate revisits,
scroll, counter/hints, background streaming, cache reset, uncached token management and a connected
host/webview flow with a deliberately delayed refresh. `test/models.test.js` covers measured level
summaries. No owning board card was supplied; card linking and G2 acceptance remain open before PR.

Tab changes no longer request health/auth status or inspect relay configurations. The status
bar updates only the connection header; its periodic check may revalidate the active tab if
its snapshot has expired. Relay checks still run after session/model changes and on the existing
timer, and their live state is merged into cached model pages. Shortcuts uses no backend calls.
Out-of-order status checks and page responses cannot take over a newer account/tab.

Controlled Chromium comparison against the previously installed build, five revisits per tab
after visiting all tabs, 100 ms per synthetic backend request, with no browser errors:

| Cached revisit | Before content | After content | Before API calls | After API calls |
| --- | --- | --- | --- | --- |
| Assistant | 226 ms | 14 ms | 5 | 0 |
| My Progress | 438 ms | 13 ms | 10 | 0 |
| Profile | 226 ms | 12 ms | 6 | 0 |
| LLM config | 224 ms | 13 ms | 5 | 0 |
| Shortcuts | 225 ms | 13 ms | 2 | 0 |

The loading screen appeared in 0.1–0.3 ms in this test. With health/auth each delayed by
1.2 seconds, Shortcuts previously took 2428 ms; now it took 11 ms and made no API calls.
These numbers measure local client orchestration and browser rendering with synthetic data,
not production latency, GPU paint time or model inference. Warm authenticated G2 remains manual.

`test/dashboard-cache.test.js` covers reuse, expiry, background refresh/failure, loading state,
mutation and scope invalidation, 401, selected conversations, uncached unlocked token management,
zero-network Shortcuts, independent status updates, obsolete status responses and relay behaviour.
`pnpm test:page` also checks immediate navigation, ignored old-tab messages, refresh/error feedback,
preserved drafts, account-header-only updates and scope reset in Chromium.

My Progress reads the Educator content from `coaching.saved.report`, matching the backend's
saved-report envelope. `test/fixtures/progress-with-coaching.json` is synthetic populated data
following this API shape. Browser regression checks cover saved summaries, patterns, suggestions,
charts, outcomes and history, missing coaching, and recovery after an unexpected rendering failure.
The host test also checks the same report envelope on fresh load and cached revisits. An unexpected
rendering failure shows a generic error and Retry instead of leaving the page blank.

### Preload at extension startup

#### Approved implementation plan

The scope below was approved incrementally by the responsible developer in the development
conversation on 18 November 2026. It is limited to the extension, its tests and this guide;
the backend API, database schema, model catalogue and AI prompts are unchanged.

| Change | Cases and regression evidence |
| --- | --- |
| Opt-in local latency capture | Disabled/enabled/reset/stop, sanitised metadata, API/stream timing, cancellation and errors: `test/diagnostics.test.js` |
| First-opening timing (I8) | Once per activation, in order, no capture needed, signed-out/failed outcomes through the panel: `test/diagnostics.test.js` |
| Faster analysis and panel reads | Immediate analysis, bounded parallelism, joined reloads, obsolete responses, partial chat refresh, failures: `test/dashboard-latency.test.js` |
| Immediate navigation and 15-second memory snapshots | Fresh/expired snapshots, retry, mutations, session/backend/401 invalidation, local Shortcuts and relay/status handling: `test/dashboard-cache.test.js` |
| Populated My Progress rendering | Synthetic saved Educator report, summary/patterns/suggestions, charts/history, missing data and rendering-error recovery: `test/fixtures/progress-with-coaching.json`, `test/page.browser.cjs` |
| All-tab startup warm-up | Assistant first, no-view startup, priority/three-read limit, sharing, failures, authentication, cancellation and disposal: `test/dashboard-preload.test.js` |

Manual acceptance of the final startup build and production latency measurements remain
separate from the automated evidence. No board card was supplied in this conversation;
linking the owning card is an open item for the responsible developer before merge.

After the backend credentials have been loaded, activation starts an asynchronous warm-up
without opening the AdaptAI view. The Assistant loads first; Progress, Profile, Models and
Shortcuts then load in the background into the same 15-second memory cache. Startup is also
triggered after sign-in, backend changes and when the view is recreated. Signed-out sessions,
rejected credentials and invalid backend addresses do not issue warm-up requests.

Opening a tab during warm-up joins its existing fetch. The initial webview `ready` message
preserves preloaded data; explicit Retry still forces fresh data. All panel reads share the
three-operation limit, and queued reads for the visible tab take priority over background
reads. The Assistant can appear before the remaining tabs finish. Background tabs never
navigate or redraw the active screen; cached Models restores its validated action data only
when it is displayed.

Failures are contained per tab; opening a tab whose warm-up failed retries it normally.
Session/backend changes, rejected credentials, mutations and disposal abort obsolete warm-up
jobs so late results cannot repopulate the cache. The existing consent and automatic Educator
settings still apply to the same GET endpoints; warm-up does not submit user tasks or chat
messages. No new stored data, migrations, AI prompts or provider settings are introduced.

`test/dashboard-preload.test.js` covers all-tab startup without a view, Assistant-first ordering,
the concurrency limit, immediate cached first visits, shared in-flight reads and `ready`,
foreground priority, Assistant availability while another tab is pending, failure and retry,
signed-out/invalid-address startup, 401, sign-out/backend-change cancellation, disposal and
automatic warm-up after sign-in.

`test/diagnostics.test.js` checks opt-in/reset/stop/bounds, metadata sanitisation, body consumption,
HTTP failures, cancellation, first text versus SSE metadata, SSE failures, and panel-load errors.

Windows notes: use `python -m uv run ...` for Python and `npx --yes pnpm@10.34.3 ...` for pnpm.
Docker Desktop must be open for PostgreSQL.

```bash
# the extension
cd vscode-extension
pnpm install
pnpm test        # type check, then every test; tests that need a backend skip themselves
pnpm package     # makes adaptai-<version>.vsix (does not install or publish)
```

```bash
# a disposable backend for the integration test (from the repository root)
docker compose up -d --wait postgres
ADAPTAI_DATABASE_URL=postgresql://adaptai:adaptai@127.0.0.1:55432/adaptai ADAPTAI_DATABASE_SCHEMA=ide_dev \
ADAPTAI_EVALUATIONS_WORKER=false python -m uv run python -m uvicorn app.main:create_app --factory --app-dir backend --port 8031
ADAPTAI_TEST_BACKEND=http://127.0.0.1:8031 pnpm test      # in vscode-extension
```

```bash
# the backend token tests and the token screen of the app
python -m uv run pytest backend/tests/test_tokens.py
cd e2e && pnpm exec playwright test tokens.spec.ts
```

| Test file | Covers | Needs |
| --- | --- | --- |
| `core*.test.js`, `format.test.js`, `sse.test.js` | Address policy, URL building, secrets, errors, the analysis document, the request, the SSE parser at every split point | nothing |
| `security.test.js` | Remote http refused, header filtering, credentials bound to origin, redirects, stream idle timeout, Stop | local stub servers |
| `flows.test.js` | Analyse, consent, secrets, failure and Retry, cancel and timeouts, Coach, diff, Apply, outcome, Use this model | nothing |
| `chat.test.js`, `profile.test.js`, `models.test.js` | The chat service, profile switches and deletions, models CRUD and evaluations | nothing |
| `dashboard.test.js`, `dashboard-flows.test.js` | The page's handler with a fake view that answers its dialogs: unknown messages and ids ignored, consent needed, token routes only, sessions (open, continue, delete), a model for one message, the Coach in the page, the export | nothing |
| `team.test.js` (with `team-data.js`) | The Team tab: words, figures, minimum size, refusals, only reads, the page's messages | nothing |
| `integration.test.js` | Register, sign in, tokens (create, list, revoke), analysis, Coach, outcome, chat, profile, models and Team, all against a real backend | `ADAPTAI_TEST_BACKEND` |

The tests of the WS2 tasks of the last plan are `learning.test.js`, `statusbar.test.js`,
`views.test.js`, `hints.test.js`, `theme.test.js` and `walkthrough.test.js` (offline), and
`progress.browser.cjs` and `team.browser.cjs` (in `pnpm test:page`). A test that gives the page a fake analysis must also try
it with the Prompt Coach installed (`coachAvailable: true`).

The self-test in a real VS Code window (`ADAPTAI_SELFTEST=1`, see the extension README) checks that
every command and keybinding is registered, signs in with a token and runs one analysis.

## How to add a feature

1. **Find the route.** Read the FastAPI route and its tests; copy the request and answer shapes into `api.ts`. If the web app does it, read its component in `frontend/src` for the wording and the rules.
2. **Put the rule in a service**, not in the page: a method on the matching class (or a new one), using `backend.api()` or `backend.events()`. Keep the consent, secret check and error text next to it.
3. **Add a `load()` branch** in `dashboard.ts` only if a screen needs new data. Return plain data: strings, numbers, arrays, booleans.
4. **Draw it** in the page script with the helpers `el`, `card`, `row`, `btn`, `intro`. Use the existing CSS classes (`card`, `row`, `btns`, `muted`, `eyebrow`, `grid2`, `grid3`).
5. **Handle the message** with a new `case` in `Dashboard.handle()`. Validate every field the page sent; use `ask()` for any form or consent and `act()` to run the call (it shows a failure, refreshes and redraws).
6. **Test it:** a stub test for the flow, an assertion in `integration.test.js` against the real backend, and, if it can be misused, a case in `dashboard.test.js`.
7. **Update the docs:** the function map in ADR-013, the README table, and move the backlog item to done with the date.

### Rules for the page script (it is inside a TypeScript template literal)

* No backticks in the page script. Write a backtick as `\\x60` (two backslashes) in the source.
* A backslash in the page script is written twice in the source (`\\n`, `\\.`), once it is compiled.
* No `innerHTML`, no `eval`, no inline event attributes, no remote fonts or scripts.
* Check the script after a change: extract it and run `node --check`, then open it with mock data (a local static server and the Browser pane) to look for errors. Never ship a page you have not at least parsed.

## Definition of done for a screen

* Works signed in, signed out, with the backend unreachable, and with a failing request (a clear message, never a silent blank).
* Works in a narrow side bar (about 300 px) and in a wide one, in the light and dark themes.
* Every form is a dialog with required fields marked, a clear cancel, and no data sent before the final button.
* The text is the app's text where the app has one.
* Tests as in "How to add a feature", and the manual check in the [backlog](vscode-extension-backlog.md#manual-acceptance-checklist) done in a real VS Code window.

## The code assistant

Requirements F-IDE-04 and F-IDE-05 ([requirement](vscode-extension-requirement.md)). It uses the AdaptAI chat model through the backend, never the VS Code chat or Copilot, and has no `/` commands. Each id below is the start of a test name (`sel_`, `chg_`, `app_`, `ui_`); the tests were written before the code.

**Selection in the chat (SEL).** A button in the chat box, **Selection: Off / On**, decides whether the selected code goes with the message.

| Id | Requirement |
|---|---|
| SEL-01 | The button is Off at first. While it is On and code is selected, it shows what will be sent (`service.ts · 7–9`). |
| SEL-02 | With the button On and code selected, Send adds to the message the file path, the language, the line range and the code. The answer streams in the chat as usual. |
| SEL-03 | With the button On and nothing selected, nothing is sent and the box says to select code or switch the button off. |
| SEL-04 | The message of the user shows what they typed, with a caption `file · lines` and the code folded. The same after the chat is opened again from the backend. |
| SEL-05 | A message is at most 8000 characters. A longer selection is cut at a line break and the message says how much was sent. The text the user typed is never cut. |
| SEL-06 | The confirmation for an external model and the secret check that already exist apply to the code too. No new question is added. |
| SEL-07 | The title of a chat that starts with a code question or a change request is only what the user typed, never the rule text or the code. |
| SEL-08 | Before sending (release plan task E2). With Selection On and code selected, a line above the box says what will be sent (file and lines, number of lines and characters) with **Show** to open the exact text that goes with the message, the same text the message will carry. If the selection is too long for one message, the line says before sending how much will be sent (the first N of M characters), or that it is too long and to select less. With Selection Off, or nothing selected, there is no line. |
| SEL-09 | Code in a file that holds secrets by convention (`.env`, `.env.*`, `*.pem`, `*.key`, `id_rsa`, `.npmrc` and similar) is never offered, previewed or sent: the Selection button shows nothing, Send says why, and Suggest a change says why and asks nothing. The same rule as Analyse (release plan E2). |

**Suggest a change (CHG).** The command **AdaptAI: Suggest a change** (palette and right click on a selection) and the button **Suggest a change** in the chat box (BTN-01) start it. The proposal always appears in the editor, not in the chat.

| Id | Requirement |
|---|---|
| CHG-01 | The command asks one thing in the box at the top: what should change. With nothing selected it says so and stops. |
| CHG-02 | The selection is widened to whole lines. The model gets the instruction, the lines and the rule: one short sentence and exactly one code block that replaces them. |
| CHG-03 | An answer is usable only with exactly one closed, non-empty code block. Otherwise the file is not touched and the message says which of the three it was (none, several, empty). |
| CHG-04 | Blank lines at the start and the end of the selection are kept in the proposal. Nothing outside the selected lines changes. |
| CHG-05 | A request that does not fit in 8000 characters is refused, never cut. |

**Review the change in the VS Code diff (APP).** The proposal opens in the editor's own diff view and nothing is written to the file until it is accepted (release plan task E1).

| Id | Requirement |
|---|---|
| APP-01 | The proposal opens in a VS Code diff: the file as it is on the left, the same file with the proposed lines in place of the selected ones on the right. The file is not touched. The diff's title bar has **Accept** and **Reject**, and the commands are in the Command Palette while a proposal waits. |
| APP-02 | Accept replaces the selected lines with the proposed ones in one single edit: one Ctrl+Z puts the file back as it was. It closes the diff and the file is not saved by it. Reject closes the diff and changes nothing. In both the buttons go away. Both act on the proposal of the diff in front, also with the cursor on its left side; with no proposal diff in front, on the latest proposal still waiting. |
| APP-03 | Only the selected lines are replaced. Lines outside them may change while the diff is open without harm. Accept writes where the selection was when nothing above it changed, the same code is still there and no copy of it is gone. Otherwise it finds the code where it is now, only if there was one place with exactly that text when the proposal was made and there is one now; in any other case it does nothing and says so. If the selected lines themselves changed after the proposal was made, Accept does nothing and says so (APP-07): it then writes only where those lines are, and only if they are as they were again. The same text elsewhere is not them. |
| APP-04 | A second proposal in the same file replaces the first one. A proposal whose file is closed is forgotten. Accept or Reject with nothing waiting say so and change nothing. |

**The chat page (UI).**

| Id | Requirement |
|---|---|
| UI-01 | The chat follows the newest message: when you send, for every part of the answer, and when a chat opens. If you scrolled up to read, it does not pull you down until you send again or go back to the end. |
| UI-02 | The list of messages is what scrolls. The box to write stays at the bottom and never covers a message. |
| UI-03 | From 300 to 1200 px wide nothing is cut off and the page never scrolls sideways. Under 900 px the menu is a bar of tabs at the top instead of a column. |
| UI-04 | At 300 px the bar of tabs has no scroll bar of its own: its tabs wrap onto more lines instead (two or three, depending on the width). |
| UI-05 | When the backend is not reachable, every tab shows a clear message, "The backend is not reachable", with **Try again**, on top of what it already shows, and no second message about the same failure. When it is reachable again the tab loads by itself. |

**Buttons in the chat box (BTN).** The same actions as the commands and key bindings, one click away. The commands, the right click menu and the key bindings stay.

| Id | Requirement |
|---|---|
| BTN-01 | **Suggest a change** uses what is written in the box as the instruction and the code selected in the editor. It is never greyed out: with an empty box or nothing selected, a click says what is missing next to the box. It sits with Analyse and Send as a button of the same weight. It does not need the Selection button. The proposal then opens in the diff as in APP-01. |
| BTN-02 | The Prompt Coach is the ✦ button by the box; there is no second button for it. It opens on the text in the box with its three modes (Rewrite, Edits, Tips) to choose from, and nothing is sent until you press **Improve with Prompt Coach**. |
| BTN-03 | With Selection On, Send analyses the selected code (SEL-02). There is no separate Analyse-the-selection button in the chat. |
| BTN-04 | Both buttons fit at every width of UI-03, wrapping onto a second line when they must. |
| BTN-05 | The lists that open from the box (model, Prompt Coach, chats) open inside the window at every width, and the box never has a scroll bar of its own, also with a long model name. |

**The Prompt Coach on the selection (IMP).** `Ctrl+K Ctrl+E` on a selection or a file starts the Prompt Coach, the same Coach as the ✦ button, on that text.

| Id | Requirement |
|---|---|
| IMP-02 | It first asks how the Coach should help, in a list at the top: **Rewrite**, **Edits** or **Tips**, with the last mode used (or else `adaptai.coachMode`) on top. Escape sends nothing. Rewrite and Edits end in the diff of IMP-01; Tips changes nothing in the file and shows the tips with the analysis. The Coach works on an analysis of the text (the backend needs its id), so the analysis is made as part of the same step; if the very same text was analysed before in this window, that analysis is used again and only the Coach request is sent, with its own confirmation when the model is external. |
| IMP-01 | When the improvement is shown as a diff (`adaptai.improveApply` = `diff`), the diff's tab bar has **Apply** and **Dismiss** buttons, and the same two commands are in the Command Palette while a diff waits. Apply replaces the text (Undo brings it back); Dismiss leaves it. Both hide the buttons. The notice "apply the improved prompt?" stays, but a missed or hidden notice does not lose the improvement. With nothing waiting, Apply says so and changes nothing. |

**How you described it (RQ, release plan task E5).** Since PR #92 and #95 of WS4 the analysis can carry `profile.request_quality` (seven dimensions: objective, context, constraints, risks, ambiguity, success criteria, audience and format; each 0 missing, 1 partial, 2 clear, or not needed), a `request_quality_summary` and an `educator_hint`. For a code request these are the checks E5 asks for: the expected behaviour (objective), the constraints and an acceptance test (success criteria). The IDE shows them as the web app does and never invents them.

| Id | Requirement |
|---|---|
| RQ-01 | When the analysis has request quality, the Analysis document and the chat panel show "How you described it": "N of M clear" and one line per dimension (Missing, Partial, Clear or Not needed) with the assessor's reason. The dimension names and the three words are the ones of the web app. |
| RQ-02 | When the analysis has an Educator hint, it is shown above the table in the web app's words (the dimension, "X of your last Y tasks"), with no button that sends anything: dismissing it is done in the web app. |
| RQ-03 | When the analysis has no request quality (the active rubric is 2.0, or an older backend), nothing is shown and nothing fails. A reason that the backend marks as not retained ("Reason is not retained in history.") is left out. |
| RQ-04 | Nothing in this section sends the text of the request anywhere new: it only shows what the analysis already returned. |

**Project context (PRJ, release plan task E4).** The analysis also gets the language, framework and test runner of the project, so a recommendation fits the kind of work.

| Id | Requirement |
|---|---|
| PRJ-01 | Language, framework and test runner are detected from the manifest files at the top of the workspace folder (`package.json`, `tsconfig.json`, `requirements.txt`, `pyproject.toml`, `go.mod`, `Cargo.toml`, `pom.xml`, `build.gradle`). Only names from a fixed list can come out. Package names, file text and paths never do, however the files are written. |
| PRJ-02 | The values go with an analysis as one short line in its task context (`Project: TypeScript, React, Vitest`), never in a chat message. The message after the analysis says what was sent. Nothing is added when nothing is detected. No file content leaves the machine for this. |
| PRJ-03 | The setting `adaptai.projectContext` (on by default) turns it off; when off nothing is added and the message says nothing. The setting's text lists what is sent. |

**Analysis result (RES).**

| Id | Requirement |
|---|---|
| RES-01 | The message that follows an analysis names the backend (its address) and the model, so the user sees where the text went. A question before sending still appears only for an external model or a whole file. |
| RES-02 | The Prompt Coach follows the same rule. LM Studio, Ollama and the demonstration model of the backend are not external: for them the Coach asks nothing about a selection, never says the text goes outside the machine, and sends no consent. Every other provider, one the extension does not know included, asks as before. When the analysed text was a whole file, the Coach request that uses that analysis again still asks, whatever the model and the `adaptai.confirmExternal` setting. |
| RES-03 | RES-02 holds for every command that asks the Coach with an analysis made earlier, **Coach the clipboard** included: nothing goes to an external model without a question (unless the user chose not to be asked again, for text that is not a whole file), and a model that is not external asks nothing about that text. The question names what is sent now: the selection, the whole file, the clipboard text or the typed text. |
| RES-04 | The question before a Coach request names the model that made the analysis, which is the one the Coach uses, also when the assessor handed the task over to another model. It says the text is sent to the Prompt Coach, not that it is analysed, and its button is **Send**. |
| RES-05 | When the model of the analysis cannot answer the Coach (rate limit, no credit, time limit, unavailable), the panel offers your own models, with cheap ones for OpenRouter, and asks only the Coach again. The text goes to that model only if you pick it; Escape keeps the general suggestions. |

**Fixes found in testing (FIX).** Defects found while testing the extension on 30 Nov and 1 Dec 2026.

| Id | Requirement |
|---|---|
| FIX-01 | **AdaptAI: Retry** repeats the latest analysis, wherever it was asked (a command, the panel or `@adaptai /analyse`), with the same text and in the same session, also when you picked another session to continue after the failed attempt; one asked with no session to continue gets none. It never repeats an older one. It only analyses: its question announces no Coach request, and the message that follows offers the Coach. |
| FIX-02 | When a Coach request fails, the reason is shown. From **Improve the prompt**, **Coach the clipboard** or the Coach on an analysis a warning says so, also when the analysis was made earlier and no document opens; a request you cancelled adds no warning. In the panel the reason shows with the analysis and in the Coach box. |
| FIX-03 | **Apply** writes the proposal that its diff shows. A waiting proposal stays until a new one is shown in a diff or applied: when a new request fails or is cancelled, or its notice is ignored, **Apply** still writes the waiting one. A new proposal's diff closes the earlier Coach diff, and **Apply** and **Dismiss** appear only on a Coach diff. **Apply** on the notice of a proposal that was replaced or already answered writes nothing and says so. |
| FIX-04 | After asking the Coach on an analysis, only the proposal of that request is offered: a request that failed or was cancelled offers no earlier text, in a notice, in the panel or in the analysis document. A notice acts on the proposal it announced. |
| FIX-05 | Opening the full report of an analysis from the history does not replace an analysis still held in this window: its text, its Coach and its disputes stay. |
| FIX-06 | Signing out stops the relay at once, also right after it was last checked, and a check of the models still running then does not start it again. |
| FIX-07 | The password session of **API tokens** (Profile) belongs to the backend and the sign-in it was confirmed with: it is sent only to that backend, and any sign-in or sign-out ends it. A password confirmed while the sign-in or the address changed opens nothing. |
| FIX-08 | An analysis in the chat or the panel names an earlier analysis only from the session the request goes to, and a chat message carries an analysis only of its own chat. After **Continue this session** is stopped, the next analysis and message go through; an analysis still running then does not bring the continuation back. |
| FIX-09 | The chat does not go on in a conversation that is not there for you. After a sign-in or sign-out, a change of backend address, deleting the current conversation in the history or in the list of chats, or **Delete all usage history**, the next request starts a new one (earlier chats stay in the list); so does a conversation kept from an earlier window that the backend no longer has. **Retry** forgets a request made before a sign-in, sign-out or change of backend, or in a session deleted since. A deleted session takes with it what the window holds of it: its analyses leave the panel and are not used again, it is no longer continued, and a Coach proposal on them is not applied or copied. |
| FIX-10 | The panel's **Latest analysis** is the one last asked about: when **Improve the prompt**, **Coach the clipboard** or the Coach on an analysis uses an earlier analysis, the panel shows that one, with the Coach's answer or the reason it failed. |
| FIX-11 | An answer of the LM Studio relay goes only to the backend and the sign-in that asked for it. When the backend address or the sign-in changes while a request runs, the extension stops the request to LM Studio and sends nothing more of it. |
| FIX-12 | Accept never writes a proposed change on another copy of the selected code (APP-03). |
| FIX-13 | **Accept** and **Reject** act on the proposal of the diff in front (APP-02). |
| FIX-14 | An analysis or a Coach request answered after a sign-in, sign-out or change of backend address is dropped: nothing of it is kept, shown or written, and a message says so without the text. One not sent yet is not sent. The same holds for a chat message and a retried answer: one not sent yet is not sent, and an answer still arriving is stopped. A Coach proposal made before the change is not applied or copied, and asking for it says so. |
| FIX-15 | The Coach uses the latest analysis of a text. When the backend says an analysis is no longer stored (deleted in the web app, for example), the next request analyses the text again. |
| FIX-16 | Signing in or registering with a password on a backend that asks for the Privacy Policy to be accepted first gives no token: the backend refuses it with `policy_acceptance_required`. The message then says so instead of only "Signed in" or "Account created": accept the current Privacy Policy in the web app, then sign in again so this window gets its own token. Until then the window works with the browser session, which the backend counts as web, not IDE. A backend that has no tokens at all (404) does not get this message. |

**Chat participant (PAR).**

| Id | Requirement |
|---|---|
| PAR-01 | The extension registers the `@adaptai` chat participant once when it starts, so VS Code reports no error about it and the participant is released with the extension. |

**Default backend address (CFG-03).** The extension is for the deployed app, so a new installation needs no setting.

| Id | Requirement |
|---|---|
| CFG-03 | With no setting, the extension uses `https://adaptai-team2-api.onrender.com`. `adaptai.backendUrl` still overrides it: `https://` for any address, plain `http://` only for this machine (`localhost`, `127.0.0.1`, `::1`), as in CFG-02, so a local backend is one setting away. The default in `package.json` and the one the code falls back to are the same value. The free hosting sleeps when idle, so the first request after a pause can take about a minute; the extension does not hide that. |
| CFG-04 | A request to the backend waits up to 40 s before giving up (it was 3 to 20 s), so a sleeping free server has time to wake. LM Studio on this machine (5 s) and the call that ends a session at sign-out (3 s) keep their short limits. A start slower than 40 s still fails once. |
| CFG-05 | Before a sign-in (password, token or new account) the extension checks that the server is awake: a progress notification "Connecting to AdaptAI…" says, after 3 s without an answer, that the server is waking up and may take up to about a minute and a half. **AdaptAI: Check the backend** waits the same way ("Checking the AdaptAI server…") (C34). When `/api/health` runs out of time it asks once more (up to 2 × 40 s), so a wake of about 48 s still signs in. When both tries run out of time nothing is sent and the message says the server did not answer in time and may still be waking; any other failure is left to the sign-in's own message. A timeout elsewhere says the server may be waking up or the model may be busy. When the server does not answer, the status bar, Check the backend and the side page say the cloud server may be waking up; only a local address (localhost, 127.0.0.1, ::1) is told to start it (C34). A rejected token names **Sign in with a token** (cloud) before **Sign in** (local) (C35). |

**Refused backend address (CFG-02).** When `adaptai.backendUrl` is refused (plain http to another machine), an error message says why with **Open settings**, and the signed-out view of the page shows the same reason.

**LLM config (CFG-01).** The page only lists, adds, tests, edits and deletes models. It has no "Use for chat" button and no "chat model" label; the model is chosen in the box of the chat (Model), and later a model suggested by the app can be offered there too.

**Decisions.** The backend takes only text in `content`, so the code travels inside the message, written by the extension; the page and the loaded history hide it behind the caption. The change request is a message in the current chat, so it also appears in the chat list. The default backend address is unchanged. Left out on purpose: the VS Code chat, `/` commands, a side by side comparison, a key binding and a refusal of files by name.


**Code that changed (APP-07, release plan task E1).** A proposal is never applied to code that changed after it was asked for: if the selected lines changed while the model was answering, nothing is written; if they changed after the proposal was shown, Accept does nothing. Both say so with an **Ask again** button that opens the question again with the same instruction filled in. Lines outside the selection may change: only the selected lines are ever replaced. When that code is in the file more than once, a change above it makes Accept do nothing (APP-03).

**Measuring a model (release plan task E1).** `test/edit-samples.cjs` holds 10 sample edits (rename, type hints, async/await, JSDoc, early return and others), each with a check that the code does the change. `test/measure-edits.cjs` sends them through the extension's own chat code to a real backend and model and prints, per model, how many answers were usable (exactly one closed, non-empty code block: the rule of CHG-03) and how many also do the change. Use a throw-away account, because every sample starts a chat:

```bash
ADAPTAI_URL=http://127.0.0.1:8033 ADAPTAI_TOKEN=adaptai_pat_... ADAPTAI_MODELS=<id>,<id> node test/measure-edits.cjs report.json
```

`ADAPTAI_MODELS` are ids from `/api/llm-options`. The offline test `edit-samples.test.js` checks that every sample's reference answer is usable and passes its check, and that the original does not.

**Known limits.** The diff shows only the file as it was when the proposal was made; if lines outside the selection change meanwhile, Accept still replaces only the selected lines. The tests use a stand-in for VS Code; checks 31 to 36 of the [acceptance run](vscode-extension-acceptance-codex.md) are the only proof in a real window. The change prompt has not been measured with a real model.

## WS2 tasks to the AI freeze and after (plan of 28 November 2026)

Requirements for the cards of the plan "What Remains". The tasks that change what the model receives (E0, E5, the AI log) come first.

**Coach use from the IDE (ACC, task E0).** The Learning views need to know whether a Coach suggestion was accepted. The backend side (migration 014, `coach_uses`, the endpoint) was task E0b of WS4 and is in `develop` (#110): the answer is recorded once the Coach was asked for that analysis, and answering again replaces it.

| Id | Requirement |
|---|---|
| ACC-01 | Apply on a Coach proposal (the diff's title bar button, the command, the notice, or **Apply** after the Coach was asked from an analysis) sends `PUT /api/prompt-coach/{analysis_id}/accepted` with `{"accepted": true}`, only after the text was replaced where it was. When it could not be replaced (it changed meanwhile, or the editor refused the edit) or there is no place to replace, the proposal opens as a new file and nothing is sent. Dismiss sends `{"accepted": false}`. One request per proposal, and no text in it. |
| ACC-02 | Nothing is sent when there is no proposal waiting, when the notice is closed or answered "Not now", or when `adaptai.improveApply` is `replace` (no button was pressed). |
| ACC-03 | A backend that answers 404 or 405 (older than E0b) is ignored: no message. Any other failure shows one warning and never undoes or delays Apply or Dismiss. |
| ACC-04 | Against a backend that has E0b, Apply and Dismiss are recorded: the call succeeds for an analysis whose Coach was asked, can be repeated, and shows no warning. Proved against a real backend in `test/integration.test.js`, not only with a stand-in. |

**Coach for code requests (COD, task E5).** This changes a prompt, in the backend (`backend/app/prompt_coach.py`).

| Id | Requirement |
|---|---|
| COD-01 | A request is treated as a code task by fixed rules on its text (a code fence, a source file name, a call such as `load()`, an error type written with its capitals, or phrases about code in English or Portuguese) or when its analysis asked for the `code` capability. A word that also has an everyday meaning (script, function, code, query, endpoint, bug) counts only next to programming context, and a library name such as Node.js is not a file name. No model call decides it. |
| COD-02 | For a code task the Coach also checks the expected behaviour, the constraints and an acceptance test. They are asked under the existing dimension `ambiguity`, so the response keeps its shape and the apply-on-click rule is the same as for any suggestion. |
| COD-03 | For a request that is not a code task the system prompt and the message sent to the model are exactly the same as before. |
| COD-04 | When the model cannot answer, a code task gets one fixed question for each of the three checks. |

**Theme colours (THM, task UX2).**

| Id | Requirement |
|---|---|
| THM-01 | The page takes every colour from the VS Code theme variables, so it follows light, dark and high contrast themes. No fixed colour is left in the page style. |
| THM-02 | In high contrast themes cards, buttons and fields have a visible border (`--vscode-contrastBorder`) and the focused control has a visible outline. |

**Status bar (SBR, task UX5).**

| Id | Requirement |
|---|---|
| SBR-01 | When signed in, the status bar shows the level (Starting, Developing, Proficient, Expert) once there is one, and the number of tasks without feedback when it is not zero. |
| SBR-02 | A click opens the Progress tab. |
| SBR-03 | Signed out, offline or with an older backend, the item shows only AdaptAI and the connection state, with no error. |

**My progress in the IDE (PRG, task L18).**

| Id | Requirement |
|---|---|
| PRG-01 | The Progress tab shows three numbers (estimated savings, tasks solved, level with its trend) in the web app's words, the radar of the 7 dimensions with a text table, the weekly goal and the latest pattern with its sentence. Savings say "Not measured yet" until the backend measures them (`GET /api/progress/savings`, see [metrics.md](metrics.md)). |
| PRG-02 | A filter chooses all tasks or IDE tasks. IDE tasks are shown only when the backend says it filtered (`range.surface` is `ide`); otherwise the page says the server cannot filter yet and shows no number as if it were filtered. |
| PRG-06 | A solved rate is written as a percentage only from 5 tasks; below that the counts are shown. A saving is written only when the server says it measured one, with the reference model and the price date. |
| PRG-03 | Tasks without feedback are listed and can be answered there (solved, solved after refining, not solved with a reason, skip). When the list cannot be read, the page says so and shows no count and no "nothing is waiting"; the same holds for the figures, which say whether the server lacks them (404 or 405) or they could not be loaded. |
| PRG-04 | A link opens the web app. |
| PRG-05 | In the analysis panel, a dimension scored Missing or Partial can be disputed with a passage of the request, when the request is still in this window and the score is below its ceiling. The page shows the outcome. A passage of several lines is found whatever the line endings of the file, and is sent as the request writes it. An external model asks for consent first. |
| CHK-01 | **Try it yourself** on a model: nothing is sent before **Start**; each answer is judged before the automatic verdict is shown; closing a dialog stops the check; the result is described as a first impression, not a measurement. |

**One side panel (VIEW, task UX1).**

| Id | Requirement |
|---|---|
| VIEW-01 | The AdaptAI view in the activity bar has three main tabs: Analyse, Chat and Progress. Team, Profile, LLM config and Shortcuts are secondary tabs. |
| VIEW-02 | Analyse works without the command palette: analyse the typed text, the selection, the file or the clipboard, coach the selection, and read the result in the tab. |
| VIEW-03 | Every command keeps working for keyboard users; the commands that open the page open the matching tab. |

**Welcome walkthrough (WLK, task UX3).**

| Id | Requirement |
|---|---|
| WLK-01 | A VS Code walkthrough has four steps (sign in, first analysis, Prompt Coach, My progress), each with a button that runs the command and completes the step. |

**Coach hint in the editor (HNT, task UX4).**

| Id | Requirement |
|---|---|
| HNT-01 | While text is selected in a prompt (a plain text, Markdown or untitled document), the status bar says which parts seem to be missing (expected result, constraints, how to check it), from fixed local rules. Nothing is sent. |
| HNT-02 | Before the Coach is asked from the editor, the list of modes shows the same missing parts. When the same text was analysed and the backend scored it, its Missing and Partial dimensions are named instead. |
| HNT-03 | The setting `adaptai.editorHints` (on by default) turns the hint off. |

**Team in the IDE (TEAM).** The team screens of the web app (WS3, `frontend/src/Team*.tsx`, ADR-016), asked for by the owner of WS2 on 30 November. The extension signs in with a token, which the backend lets read team data and never change it (a leaked IDE token cannot change a team), so the tab only reads.

| Id | Requirement |
|---|---|
| TEAM-01 | A secondary Team tab lists the person's organisations (Demo, Admin or Member) and their groups with the role and, when the server gives it, the size, in the web app's words. A server without Team Scope says so. A person in no organisation is told to start one or use an invite in the web app. |
| TEAM-02 | An admin or manager opens a group's dashboard for the last 4, 8 or 12 weeks: the totals, the table by week and the notes on demo data. A week or a group under the minimum size shows no number. |
| TEAM-03 | The dashboard also shows how the group learns: typical level, trend and members per level on each dimension, shared patterns with the advice for the team, feedback and Coach rates, and the team goal of the week. A figure without enough members says so. |
| TEAM-04 | A person who runs more than one group can compare them side by side on the same figures. |
| TEAM-05 | A member opens Sharing for a group and sees whether they share their learning, since when, and exactly what the managers see or would see, when this version has the individual view. |
| TEAM-06 | The team goals of the person's groups appear on the Progress tab under All tasks. |
| TEAM-07 | The extension sends only reads, for groups in the person's own list and views their role allows, and never asks for another person's view. Organisations, groups, invites, members, learning controls, consent, the choice of the team goal and the members who share are handled in the web app, through **Open the web app**. |
| TEAM-08 | A refusal (group gone, role, not a member, view switched off) shows a sentence and keeps the way back. A part that fails does not hide the others. |

## Known limits today

* The tasks of 28 November (E0, E5, UX1 to UX5, L18) were tested with the VS Code stand-in, in Chromium
  and against a demonstration backend. None was clicked through in a real VS Code window.
* E0: the endpoint it calls (task E0b, WS4) is in `develop` since #110, so Apply and Dismiss are recorded
  there. The Coach's **Use this text** button in the page reports nothing; the card names the diff.
* E5: the changed Coach prompt has not been evaluated on the production model.
* L18: a backend without the `surface` filter ignores `?surface=ide`, so the IDE says it cannot filter.
  A task counts as IDE only when it was made with a personal API token. Dimensions,
  levels and disputes stay empty while the active rubric is 2.0. The weekly goal is shown but not changed,
  is hidden under the IDE filter, and patterns carry no date.
* Team: read only by design (writes need the browser session). The web app opens at its first page, not at
  the group. The individual view appears only when the server has `ADAPTAI_TEAM_MEMBER_VIEW` on, and the
  views of members who share are only in the web app. Not clicked through in a real VS Code window.
* The 4 `test_postgres.py` SQLite-import tests fail on Windows (`WinError 32`); they are in code this change does not touch and were not run on a clean develop.
* Supabase mode is only tested with a stubbed Supabase.

**IAedu in the chat (IAE, after [iaedu.md](iaedu.md)).** The backend can offer GPT-5.5 through IAedu as a chat model, off until it is configured there. The extension lists what the backend lists.

| Id | Requirement |
|---|---|
| IAE-01 | With IAedu chosen, the web app's notice (slower than Groq, limited credits, Analyse still uses Groq) shows under the chat box, in the confirmation before sending and while the answer is awaited. The model list carries the short line "Slower; limited project credits." and lists IAedu after the other models. A quota error says that the project credits are used up and to answer with Groq. |
| IAE-02 | IAedu is only an explicit choice: it is never picked by itself and is never used to analyse a task or to test a connection. |
| WEB-01 | My progress: the radar waits for 5 **assessed** tasks and says how many there are; solved tasks are split into at once, after refining and in total, with rates worked out from the counts; a note says the lower figures count all tasks. Team pages name the last closed day. |
| WEB-02 | Recommendation: a one-sentence summary first; a model that does not cover every need is "Best available for you" (the alternatives keep "Falls short"), its table says "Not fully"; the level notes and the technical line are folded. |
| WEB-03 | Under the answers of the open task the chat asks **Did this solve your task?** (Yes / Yes, after refining / No) and saves at once. |
| WEB-04 | A message with a Coach question still in square brackets is not sent before **Send anyway**; a message that did not reach the chat goes back to the box. |
| WEB-05 | An answer never loads an image: outside fenced code, "![" is broken with a zero-width space. |
| WEB-06 | Model status badges explain themselves; an analysed or used chat is listed, an empty one is not; `invalid_origin`, `invalid_characters`, `invalid_value` and server errors without a code read as sentences. |
| WEB-07 | When the project's assessor hits a rate limit, has no credit, times out or fails, the extension offers the user's own models for that request (OpenRouter with cheap structured-output models, or the configuration's own). Nothing is chosen or sent without the user's choice. The web app does not offer this yet. |
