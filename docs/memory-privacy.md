# Profile, memory and usage history

28 October 2026. Local implementation decision draft, following the user's requested
UI and privacy alignment. This does not mark ADR-005 accepted or replace the
Architecture Owner's review of the product's sensitive-data policy.

The Product Specification section 8 and ADR-005 require usage metadata rather than
raw task logs. Earlier local persistence stored task text and provider explanations;
schema v3 removes those fields from active history. Scores, recommendation/eligible
tiers, choices, IDs and timestamps survive. Evidence/explanation text is replaced
with fixed placeholders. Task-derived titles become opaque session labels. Tasks and
task-specific context remain transient, including when memory saving is enabled.

Profile & settings replaces the inactive Team view navigation item. Organisation
aggregates remain a future feature with a separate purpose and privacy threshold.
My progress keeps the established dashboard and metadata history.

Two account settings are independent and initially disabled:

- Save memory: record derived profile values and tier choices for future use.
- Use memory: allow preferences and recent learned metadata in an assessment;
  Assistant can disable this for an individual request.

Learned memory is viewable and clearable. Clearing it does not erase progress or
manually entered preferences. Disabling saving does not erase previous entries.
Deleting a usage session also removes its associated learned entries.
Saving or changing preferences does not invoke an external model. Assessment with
an external provider requires consent for the task and enabled memory together.
Only the latest 20 learned entries are included; raw historical tasks are never sent.

User-entered preferences are an explicit extension separate from session logging.
They can be edited or cleared by saving an empty value. AO/PO review is still needed
for the preference fields, retention period and derived-memory use in the product
baseline. No sensitive information should be requested as a preference.

The historical metadata-only decisions below were extended by the user's explicit request on
30 October for optional conversation storage. Current behaviour is described at the end of this
file; existing metadata-only consents were not converted into task-text consent.

Derived history also retains provider/version/usage diagnostics for reproducibility.
This metadata set needs reconciliation with the specification's narrower list;
the implementation must not be presented as formally accepted policy compliance.
Personalised coaching now uses derived history as described in the 29 October update below.

Schema v3 cleanup is irreversible in the active database. Existing backups, cloud
sync versions and exports can retain legacy content; the migration does not delete
external copies or promise forensic erasure. No automatic raw-content backup is made.

Existing v1/v2 databases with sessions now block startup instead of automatically
removing content. After reviewing the removal, stop backend workers and explicitly
run `uv run python scripts/migrate_privacy.py --remove-legacy-task-content`. Fresh
databases and already migrated v3 databases start normally. Test collection and test
fixtures both use temporary databases; importing the app during tests cannot migrate
the developer database.

The Assistant now follows the account use-memory setting directly, without a separate
UI switch. Schema v4 adds per-user model configuration and encrypted credentials;
it does not change history retention or run another content-redaction migration.


29 October 2026: Progress workflow and coaching

The separate Allow checkbox is replaced by explicit Analyse and Generate guidance actions,
with destination/data notices next to the controls. The API consent gate remains enforced.
Groq coaching accepts only bounded, derived profile and choice metadata; it excludes raw tasks,
user preferences and identifiers. Structured guidance is cached per account with a source
fingerprint; stale advice is labelled and session deletion invalidates the report. Schema v5
adds this cache without modifying legacy history. Data export includes cached advice; deleting
all usage history clears sessions, choices, derived memory and coaching, with separate UI
confirmation. The account, preferences and configured provider credentials are preserved.
This implementation note does not change formal ADR acceptance status.

Schema v6 adds a separate, initially disabled automatic-coaching preference in Profile.
Its switch explains the Groq destination, derived metadata scope, inclusion of existing history,
saved suggestions and possible quota use. It authorises updates after analyses and choices,
and missing/stale report recovery when opening My progress. Disabling memory alone does not
change this separate permission. Disabling automatic coaching prevents future automatic
requests and prevents saving an automatic response already in flight; it cannot recall a request
already sent. Failures do not automatically repeat for unchanged history. Manual generation
remains available as an explicit action. Cached guidance and usage-deletion controls are unchanged.

29 October 2026: Completeness and explained changes (policy prototype-3)

Each analysis now returns a `completeness` value (0 to 100, derived from how many profile
dimensions are determined and confident, the ambiguity score and whether the result is
provisional) and, on a re-analysis in the same session, `previous_analysis_id` and a list of
`changes` for the dimensions whose value differs from that previous analysis. History stores
`completeness`, `previous_analysis_id` and `changes` with only the dimension name and its
before and after values. The evidence of each change is task-derived text: it is returned in
the analysis response but never stored in analyses or history, so later reads of a session show
changes without evidence. (Since 30 October it may also be kept inside the full AI response in
`conversation_content`, only when the user enabled "Save task text and AI responses".) The
previous analysis must belong to the same account and session and use the current profile
version; these checks run before any provider call. A re-analysis is assessed without past
conversation excerpts (numeric usage metadata is kept). No schema migration is needed; analyses
stored earlier have no completeness or changes.

29 October 2026: Educator completeness series and snapshot extensions

The Educator (Groq coaching) snapshot now also contains `completeness_series`: one integer
per session, oldest first (at most the latest 50 sessions), being the completeness of the first
analysis of that session. It is always recomputed from the stored derived profile values
(scores, required modalities, confidence) and `recommendation_provisional` with the current
policy, so analyses stored before completeness existed are included and stored completeness
values are not trusted. With fewer than five values the snapshot adds `insufficient_history`.
The series contains numbers only. (Since 30 October the only text the Educator can receive is
the opted-in `conversation_excerpts`; extensions and the series never carry text.)

Optional modules can register a snapshot extension. Its aggregates appear under `extensions`
and must be numbers or aggregates only, never text; size metrics never unlock the prompting
assessment, which still needs opted-in excerpts (ADR-009); its note is appended to the Educator
system prompt. Without registered extensions nothing is added. Extension data and the prompt
take part in the cache fingerprint, so registering, changing or removing an extension marks
saved guidance stale. No schema migration is needed.

30 October 2026: the version-2 coaching contract generates pattern explanations, next actions
and learning lessons in the same per-user report. It uses the same bounded derived metadata,
plus server-computed sample counts; it adds no task storage or additional provider destination.
The prompt treats scores as task requirements rather than personal abilities. Prompt inflation
is still unassessed: its generated explanation and exercise must acknowledge missing text, and
the structured status permits only `not_assessed`. The contract version participates in cache
freshness, so old summaries do not populate the expanded cards. Existing reports are retained
until a valid update succeeds; generated prose remains advice, not verified conclusions.

30 October 2026: explicitly opted-in conversation storage (schema v7, coaching contract v3).
The user's request authorises an OPTIONAL exception to metadata-only retention. A separate
initially disabled Profile switch explains that new task text, task context and full AI
assessment responses are stored locally, may be reused with memory permission and may be sent
to the chosen Assistant provider / project Groq. Saving is checked again after the assessment
call. No discarded historical text is reconstructed. Numeric history remains sanitised.

Both text permission and Use memory are required to include at most five bounded excerpts in
Assistant/coaching input (3,000 task characters, 500 context characters and 1,000 profile
characters each). Automatic Groq coaching additionally needs its own flag. The report records
source sample counts. Prompting can be provisionally assessed only with these samples; without
them the backend rejects any status other than `not_assessed`. Samples are untrusted content,
not task instructions, and identifying quotations are discouraged in the model prompt.

Revoking text permission stops new saving and reuse, while keeping previously stored records
for owner review/export/deletion. Revoking use permission stops reuse. Both invalidate coaching;
source fingerprints prevent in-flight generation from restoring a report after revocation or
text deletion. A dedicated clear-text action deletes stored conversations and cached advice,
leaving numeric history/settings intact. Session deletion cascades to text. Exports include
opted-in records and may retain copies after deletion. Formal ADR acceptance is unchanged.

The dashboard now displays automatic-coaching status instead of a manual generation button.
The Profile opt-in is the user-facing control for suggestions. Turning it off leaves saved advice
visible but stops new automatic calls. The existing explicit-consent POST remains an API-only
capability; the frontend does not use it. Failure messages explain that new history can trigger
another attempt, rather than directing the user to a removed retry button.

31 October 2026: optional Prompt Coach (ADR-009)

When the user's Prompt Coach switch is on, `POST /api/prompt-coach` sends the task text the
user is editing, and the dimensions of one of that user's stored analyses, to the same provider
and model as that analysis, only when the user clicks and only with per-request consent for an
external provider. Nothing it receives or returns is stored, logged or traced: not the task, the
suggestions, quotes, replacements, rewrite or open questions, whatever the memory and
conversation-saving settings are. If the user applies a suggestion and analyses again, that new
task follows the ordinary rules above (stored as text only with "Save task text and AI responses").

16 December 2026: another model for the Prompt Coach and the analysis

When the model of the analysis cannot answer (rate limit, no credit, time limit, unavailable),
the VS Code extension offers the user's own models. The text goes to the model the user picks,
which may be a different provider from the one of the analysis, and only after that choice; an
external provider still needs consent. Escape sends it nowhere else. What is stored does not
change: nothing from the Coach, and an analysis follows the ordinary rules.

1 November 2026: Prompt Coach switch per user

The server flag `ADAPTAI_PROMPT_COACH_ENABLED` is gone. Each user switches the Prompt Coach on or
off in Profile (on by default); the choice is stored as one row in `prompt_coach_settings` (user id,
on/off, time), never with task text, and is deleted with the account. With the switch off the
task field runs quick local checks only and `POST /api/prompt-coach` refuses without calling a
model.

4 November 2026: learning progress in My progress

`GET /api/progress/learning` and the Educator snapshot (`completeness_trend`) are computed from
the stored scores and confidences of the first analysis of each session: completeness per session,
early and recent means, a verdict and, per dimension, the share of first analyses where it was
determined. No task text, evidence or new table is read or stored.

5 November 2026: chat (ADR-011)

With the chat module installed, the text of chat messages and of the model's answers is stored in
`chat_messages` while the chat exists. This is a deliberate exception to the rule that task text is
kept only with "Save task text and AI responses": a chat cannot show its history otherwise. The
text goes only to the model chosen for the answer, and only when the user selects Send (the
consent for an external provider). Nothing is traced. The Educator and the coaching snapshot read
no message text. Deleting a chat deletes its messages and analyses; deleting the history or the
account deletes all of them. The OpenRouter and LM Studio providers (ADR-012) add no storage:
OpenRouter receives the chat text like any external provider, only on Send; LM Studio runs on the
backend machine and is local. `chat_settings` keeps one on/off value per user and holds no text. (`chat_model_tiers` was
removed by ADR-014.)

## Feedback per task (ADR-014)

`task_outcomes` keeps, for an analysis, the user's verdict on the task (`resolved`,
`resolved_with_refinement`, `not_resolved` with an optional reason from a fixed list, or
`skipped`), the provider and model id actually used, the card id of that model and of the
recommended one, the task needs and the
model's levels as numbers, where those levels came from (`levels_source`, a name such as
`measured` or `arena`), the completeness, and counts (answers, Retry, Stop, whether the
model was switched). It holds **no text**: the chat sends only these values. Rows are deleted
with the analysis, the session or chat, the history and the account. The Educator receives
the totals only; the calibration report of the second phase reads the counts and proposes catalogue
changes without altering anything.


7 November 2026: PostgreSQL persistence

The running backend now uses PostgreSQL in a dedicated `adaptai` schema. This changes
the storage engine, not what the application is permitted to retain or disclose.
Profile sanitisation, owner checks, consent flags, deletion cascades, coaching cache
invalidation and the separation between chat text and Educator input are preserved.
SQLite v3-v7 references above describe the historical installation. Core PostgreSQL
migrations have their own numbered/checksummed history; optional modules remain removable.

The explicit SQLite v7 import opens the source read-only, refuses a populated destination,
verifies existing credential ciphertexts with the configured key and imports all rows in
one transaction. It neither reconstructs discarded text nor enables any consent flag.
Legacy redaction remains a separate explicit tool operating on a reviewed backup.
PostgreSQL/provider backups need their own retention/deletion policy; deleting active rows
does not promise forensic removal from backups. PostgreSQL tests use generated schemas
and synthetic data, independently of the application URL. No Supabase project or cloud
data transfer is performed by this repository change.

## Model evaluations (ADR-014 A8)

`model_evaluations` holds, per evaluated model, its status, progress, cost estimate and spent
amount, provider facts, levels and the answers to the **synthetic** evaluation tasks (truncated);
no user text is ever sent or stored. `requested_by` is set to null when that account is
deleted. `evaluation_disagreements` keeps only which user disagreed with which capability, and
is deleted with the account or the evaluation.



16 November 2026: a user can delete the account in Profile (`DELETE /api/auth/account`, confirmed with the account's email and, for local accounts, the password). Every table that holds a user's data references `users` with `ON DELETE CASCADE`, so the one delete removes everything listed in this document for that account, and all its login sessions; `model_evaluations.requested_by` becomes null. In cloud mode the Supabase Auth user is removed as well when `ADAPTAI_SUPABASE_SERVICE_ROLE_KEY` is set, before the rows are committed; without the key the rows are erased and the user is told the sign-in was kept. Nothing about the deletion is logged. Backups are not erased. The Privacy Policy says the same in sections 7 and 9.

11 November 2026: the user-facing Privacy Policy (draft v0.1, completed as version 1.0 on 17 November 2026) is `frontend/src/content/privacy-policy.md`, shown in the app from the footer, Profile and the sign-in screen. It describes the behaviour documented in this file; items marked TO CONFIRM need AO/PO decisions.

## Models that run on the user's computer (ADR-015, proposed)

A configuration may be set to run its model on the user's own computer through their VS Code extension. The text of a request is sent from the backend to that user's extension and from there to the LM Studio on that computer; it is held in memory only while the request is open (a queue per user, on one backend instance) and is not stored for this reason. Nothing is opened to the internet, and a request is only ever given to the extension of the account that made it. `llm_configs.execution` (`server` or `client`) is the only thing stored.

## API tokens (ADR-013, proposed)

`api_tokens` holds, per personal token, its name, a SHA-256 hash, the first 16 characters (to
recognise it in a list), creation, expiry, last use (updated at most once a minute) and revocation
time. The token itself is shown once and never stored. Rows are deleted with the account. A token
is created and revoked only from a browser session, never by another token. It is used by the
VS Code extension (`vscode-extension/`), which keeps it in the editor's SecretStorage, bound to the
backend that issued it. No task text is stored because of a token.

## Code sent from the extension

When the **Selection** button of the extension's chat is On, or when the command **Suggest a change to the selection** is used, the selected lines go to the chat model through the backend, with the file path, the language and the line numbers, inside the message. A message is saved in the chat like any other until the user deletes the chat, so the code is saved with it. Before it leaves the machine the code is checked for keys and passwords (the user can cancel), and a model outside the machine asks its usual confirmation. Nothing is sent unless the button is On or the command is used, and a proposed change is written to the file only after the answer arrives and can be rejected before it is saved.

## Privacy Policy acceptance (17 November 2026)

- `users.policy_version` and `users.policy_accepted_at` (migration 016) record which version of
  the Privacy Policy the user accepted and when (GDPR Art. 7(1)). Nothing else is stored for
  consent. The version the server asks for is `PRIVACY_POLICY_VERSION` in `backend/app/privacy.py`;
  a test keeps it equal to the "Version" line of `frontend/src/content/privacy-policy.md`. Raising
  it makes the app ask every user to accept again before it opens.
- The acceptance record is deleted with the account (`DELETE /api/auth/account`, see above).
- The policy is readable without signing in at `/privacy`.


## The API enforces the acceptance (29 November 2026)

The acceptance screen is only the first line. `require_accepted_policy` in `accounts.py` runs inside
`current_user` and `session_user`, so every data route answers `403 policy_acceptance_required` for a
user whose `users.policy_version` is not the current `PRIVACY_POLICY_VERSION`. This covers browser
sessions, cloud (Supabase) sign-in and personal tokens (the VS Code extension). A token cannot accept;
the person accepts in the browser and the token works again. Open to everyone: `/api/auth/*` (sign in,
who am I, sign out, delete the account) and `/api/account/*` (read the state, accept). Setting:
`ADAPTAI_REQUIRE_POLICY_ACCEPTANCE` (default true). Tests: `test_privacy_enforcement.py`; the other test
files run with it off (`conftest.py`).

## Policy 1.0 and the current product (29 November 2026, plan task P1)

`frontend/src/content/privacy-policy.md` (version 1.0, not yet accepted by anyone, so the version
stays 1.0) now covers what develop stores for learning and teams: request-quality scores and
reason codes (`request_quality`), the 24-hour request fingerprint (`task_salt`, `task_hash`),
disputes, goals, hints, exclusions and the pause setting (WS4); organisations, groups, roles,
hashed invites and the member's consent (`group_consents`, WS3); and what the VS Code extension
sends (selection, project-context line, secrets never sent). Tests in
`test_privacy_account.py` keep the policy equal to the limits in code: the 24-hour window, five
disputes a day and the minimum group of five. Account deletion already removes all of these rows
(cascade; `test_the_acceptance_record_is_erased_with_the_account` and the per-table checks).
When token metering (I2) or Coach-use records (E0b) land, the policy must be raised to 1.1 so
everyone is asked to accept it again.

15 December 2026: version 1.2. Section 3 now says chat messages and answers are kept with each chat
until the chat or the account is deleted (this was already the behaviour), and section 8 lists the
browser storage added by the persona-run fixes (`adaptai-returning` in localStorage; the account-deleted
notice and the unsent draft after a session expiry in sessionStorage). Everyone is asked to accept again.

`model_checks` (migration 022) holds, per quick check a user ran, the provider, the model, the configuration id, the task ids and the verdicts (the user's and the automatic one). The model's answers and the user's text are not stored. A user can delete a check; deleting the account removes all of them (`ON DELETE CASCADE`).
