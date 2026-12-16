# AdaptAI for VS Code

The AdaptAI app inside the editor: one AdaptAI side panel (**Analyse**, **Chat** and **Progress**, then Team, Profile, LLM config and Shortcuts) with its own dialogs, plus commands, CodeLens and the diff editor in your files. See which model covers a task, improve a prompt with the Prompt Coach (diff and apply), chat with the model you chose, follow your progress and your teams, and manage your profile, models and their evaluations. It needs an AdaptAI backend (`adaptai.backendUrl`, default `https://adaptai-team2-api.onrender.com`, the deployed app; set `http://127.0.0.1:8000` for a backend on this machine). Design and decisions: `docs/adr/ADR-013-vscode-extension.md`. To continue the work: `docs/vscode-extension.md` (guide) and `docs/vscode-extension-backlog.md` (what is missing).

The extension has no model of its own and never rescores an analysis. Recommendations, levels and figures are what the backend returns: the recommendation (a concrete model, with the levels' source and whether they are calibrated), the assessor that analysed the task, the costs. The only local rules are the prompt hints, which never leave your computer.

## The side panel

Open **AdaptAI** in the activity bar. The main flows work from the panel, without the Command Palette; the commands stay for the keyboard. The page takes its colours from your VS Code theme: light, dark or high contrast.

| Tab | What you do there |
| --- | --- |
| **Analyse** | Write a request, or take it **From selection**, **From file** or **From clipboard**, or **Coach my selection**. The result is shown in the tab: recommended model and price, what the request leaves open, how you described it (with **Dispute** on a Missing or Partial dimension below its ceiling), tips and the Prompt Coach. |
| **Chat** | The conversation and the box to write: model picker, Prompt Coach (✦), **Selection: Off / On**, **Suggest a change**, **Analyse**, **Send**, the analysis panel beside it or as a sheet, and your chats (open, rename, delete). |
| **Progress** | All tasks or IDE tasks; estimated savings, tasks solved and your level; the radar and table of the 7 dimensions; the weekly goal; the latest pattern; your teams' goals; the tasks without feedback, answered there; **Open the web app**. **More figures** holds the charts, solved tasks, patterns, the Educator, choices to confirm, your sessions, **Export my data** and **Open as a document**. |
| Team | Your organisations and groups. For a group you run: the dashboard of the last 4, 8 or 12 weeks, how the group learns and the team goal, and **Compare groups**. For a group you are in: **Sharing**, with exactly what your managers see or would see. It only reads: **Open the web app** to create groups, invite, manage members, change your sharing or choose the team goal. |
| Profile | Memory and storage switches (each asks first when it sends or stores more text), preferences, API tokens (after your password), deletions. |
| LLM config | The project's models and yours (add, test, edit, delete), how each was evaluated, the consent for a paid evaluation, OpenRouter's live catalogue. |
| Shortcuts | The commands and their key bindings. |

Around the panel:

* **Welcome walkthrough** (on VS Code's Welcome page): sign in, first analysis, Prompt Coach, My progress.
* **Status bar:** the connection state, your level and the number of tasks without feedback, when the backend gives them. A click opens **Progress**.
* **Prompt hint:** while text is selected in a plain text, Markdown or untitled document, the status bar names the parts that seem to be missing (expected result, constraints, how to check it). Fixed rules on your computer; nothing is sent. A click asks the Prompt Coach. Setting `adaptai.editorHints`.
* **Commands on your files:** analyse the selection or the file (the result opens as a Markdown preview with actions: use this model, task solved, copy summary), the Prompt Coach on a selection with a diff, and **Suggest a change** with a diff.
* **`@adaptai`** in VS Code's chat view, when that view is enabled: streaming, Stop, `/retry`, `/new`, `/analyse <task>`.

### Shortcuts

| Shortcut | Command |
| --- | --- |
| `Ctrl+Alt+A` (editor) | Analyse selection (or the whole file) |
| `Ctrl+K Ctrl+E` (editor) | Prompt Coach on the selection |
| `Ctrl+K Ctrl+A` | Coach the clipboard |
| `Ctrl+K Ctrl+Y` | Analyse clipboard |

Mac: `Cmd` for the chords. The extension cannot add buttons inside another extension's panel (the Claude Code box), so for those prompts copy the text and use the clipboard commands. Rebind anything in *Keyboard Shortcuts*; the commands are in the Command Palette.

### The code assistant

* **Selection: Off / On** in the chat box sends the code you selected, with its file and lines, together with your message. The answer comes back in the chat.
* **Suggest a change** is a button in the same box; the Prompt Coach is the ✦ button by it, with its three modes. Suggest a change uses the text in the box as the instruction and the code selected in the editor; the proposal opens in the VS Code diff with Accept and Reject.
* **Suggest a change to the selection** (right click on a selection, or the Command Palette) asks what to change in the box at the top. The proposal opens in the VS Code diff, with **Accept** and **Reject** in its tab bar. Nothing is written to the file until you press Accept, and one Ctrl+Z undoes it.
* It uses the chat model you picked in AdaptAI, through the backend. There are no `/` commands and it does not use the VS Code chat.

## Signing in

* **Sign in** asks for your email and password once, signs in, asks the backend for a personal API token for this machine and keeps **only the token** in SecretStorage. The password is not stored.
* **Sign in with a token** takes a token created in the app (Profile > API tokens). It is the way in when the backend uses **Supabase Auth** (the password is then checked by Supabase in the app, never here).
* The token works with the local cookie login and with Supabase Auth, because it points at the same account. It expires (90 days by default) and can be revoked; a revoked or expired token shows as "rejected".

## While you write

Under the chat's text box the page shows **local hints** as you type: a very short description, an email address or phone number, a key or password, more than 8000 characters, and how many dimensions the last analysis was unsure about. They are computed in the page; nothing is sent. The **Prompt Coach** (✦, then Rewrite, Edits or Tips) runs only when you press **Improve with Prompt Coach**. In Profile, **Run the Coach after every analysis** (off by default, with its own confirmation) makes **Analyse** ask for it too: that is a second request with the same text.

When you **Apply** or **Dismiss** a Coach proposal shown as a diff, the extension tells the backend only that yes or no, never text. A backend without that route is ignored.

## Security and privacy

* **Where credentials may go.** One rule covers every request: plain `http://` only for `localhost`, `127.0.0.1` and `::1`; anything else needs `https://`. Nothing is sent, and nothing is even asked, for an address that fails it. An address with a user name, password, query or fragment is refused.
* **Credentials belong to the backend that issued them.** The token is stored with its origin; if you change `adaptai.backendUrl` it is not sent to the new address.
* **Requests cannot be steered.** URLs are built only from an `/api/...` path on the configured backend; only content headers are forwarded; redirects are never followed.
* **Text leaves the editor only when you run an action.** A confirmation names what is sent (selection, whole file, clipboard, chat message), the number of characters, the backend and the model, and says when it goes outside your machine. It appears for an external model or a whole file; LM Studio and Ollama on the backend are not external. A whole file always asks. "Send and do not ask again" is an explicit button, never done silently. Improve and clipboard-coach say the text is sent twice.
* **Secrets.** Text that looks like a key, token, private key or `password=` is explained first. `.env`, `*.pem`, `*.key`, `id_rsa` and similar files are never read or sent.
* **Switches that send more text ask first** (saving task text and AI responses; automatic suggestions), and say where it goes.
* A paid evaluation never starts without its own dialog: what is sent (synthetic tasks, none of your text), the estimated cost and its ceiling; an unknown price asks twice.

## Models and errors

* Analyse uses the project's **assessor** (ADR-014 A11); the model you pick is for the chat (`adaptai.chatModel`, set by **Use this model**). Without an assessor on the backend, the chat model analyses.
* Backend error codes are explained in plain words, specific to Groq and LM Studio where it helps. A failure is an error with the reason and **Retry**; it never looks like an answer.
* **Test a model connection** sends one synthetic sentence through the real path. For LM Studio it first asks LM Studio itself (`adaptai.lmStudioUrl`) what is loaded, because LM Studio answers with whichever model is loaded even when asked for one that is not.
* Cancel and timeouts are the same everywhere: a notification you can cancel (quiet), a stop after 150 s, and for the chat a stop when the backend sends nothing for 120 s (the part already written is kept).

## Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| `adaptai.backendUrl` | `https://adaptai-team2-api.onrender.com` | The AdaptAI backend. `https://` unless it is this machine (`http://127.0.0.1:8000` for a local one). |
| `adaptai.webAppUrl` | `https://adaptai-team2.netlify.app` | The web app, opened from Progress, Team and the sign-in dialog. |
| `adaptai.confirmExternal` | `true` | Ask before sending a selection, clipboard text or chat message to an external model. |
| `adaptai.chatModel` | empty | The chat model by option id; empty is the backend's Auto. |
| `adaptai.coachMode` | `rewrite` | What the clipboard command asks the Coach for, and the mode offered first on a selection. |
| `adaptai.coachAfterAnalysis` | `false` | Ask the Coach after every analysis from the page (a second request). |
| `adaptai.improveApply` | `diff` | Coach on a selection: show the diff and ask, or apply at once. |
| `adaptai.editorHints` | `true` | The prompt hint in the status bar. |
| `adaptai.projectContext` | `true` | Send the project's language, framework and test runner with an analysis, as one short line. |
| `adaptai.resultView` | `preview` | An analysis from a command opens as a rendered preview, or as a source document with actions above it. |
| `adaptai.lmStudioUrl` | `http://127.0.0.1:1234` | LM Studio's address for the connection test. |
| `adaptai.relay.lmStudioUrl` | `http://127.0.0.1:1234` | LM Studio's address for the relay (a hosted backend using the model on this computer). |

## Known limits

* **IDE tasks filter:** it needs a backend that filters the progress figures by `?surface=ide` and says so. The current backend ignores it, and the tab says it cannot filter yet.
* **Estimated savings** say "Not measured yet" until the backend measures them.
* **Dimensions, levels and disputes** need analyses that carry request quality (rubric 2.2). While the backend's active rubric is 2.0, those parts stay empty.
* The weekly goal is shown, not changed (change it in the web app). Patterns carry no date, so the first one to work on is shown.
* **Team is read only.** A backend lets the extension's token read team data and never change it. Invite links, members, the members who share their learning, your sharing choice and the team goal are in the web app, which opens at its first page (not at the group).
* On a backend that requires the Privacy Policy to be accepted, accept it in the web app first; the extension says so.
* The `@adaptai` participant needs VS Code's chat view; it was run through code and a real backend, not with a person typing in the view.
* Text over 8000 characters is cut (the API limit) and the result says so.
* The Groq free tier allows about two analyses a minute; the error says "rate limiting" and Retry works later.
* When the model that analyses, or answers the Prompt Coach, is rate limited, out of credit, too slow or unavailable, the extension lists your own models (cheap ones for OpenRouter). The text goes to another model only if you pick it. The Coach part needs a backend that returns why it failed.
* Not published to the Marketplace. Install the `.vsix`.

## Develop and test

```bash
pnpm install
pnpm test         # type check, then every test; the ones that need a backend skip themselves
pnpm test:page    # the page in Chromium (uses the Playwright of ../e2e)
```

| File | Covers | Needs |
| --- | --- | --- |
| `test/core*.test.js`, `format.test.js`, `sse.test.js` | Address policy, URL building, secrets, errors, the analysis document, the request the app sends, the SSE parser at every split point | nothing |
| `test/security.test.js` | Remote http refused everywhere, header filtering, credentials bound to origin, cookies, redirects, stream idle timeout and Stop | nothing (local stub servers) |
| `test/flows.test.js` | Analyse, consent, secrets, failure and Retry, cancel and timeouts, the Coach, diff, Apply, outcome, Use this model | nothing |
| `test/chat.test.js` | The participant, streaming, split characters, Stop, errors, Retry, `/analyse`, the list of chats | nothing |
| `test/profile.test.js`, `models.test.js` | Switches and their consents, deletions, preferences, My progress, models CRUD, evaluations and the consent to a paid one, the OpenRouter catalogue | nothing |
| `test/learning.test.js`, `statusbar.test.js`, `views.test.js`, `hints.test.js`, `theme.test.js`, `walkthrough.test.js` | My progress and disputes, the status bar, the Analyse tab and its sources, the prompt hint, theme colours, the walkthrough | nothing |
| `test/team.test.js` | The Team tab: the words and figures, the minimum group size, refusals, reads only | nothing |
| `test/*.browser.cjs` | The page in a real browser: layout, navigation, progress, Analyse, Team | Chromium |
| `test/integration.test.js` | Sign in, tokens, analysis, Coach, outcome, chat, profile, models and Team against a real backend on PostgreSQL in demonstration mode | `ADAPTAI_TEST_BACKEND` |

A disposable backend for the integration test (from the repository root, with PostgreSQL from `docker compose up -d --wait postgres`):

```bash
ADAPTAI_DATABASE_URL=postgresql://adaptai:adaptai@127.0.0.1:55432/adaptai ADAPTAI_DATABASE_SCHEMA=ide_dev \
ADAPTAI_EVALUATIONS_WORKER=false ADAPTAI_REQUIRE_POLICY_ACCEPTANCE=false \
python -m uv run python -m uvicorn app.main:create_app --factory --app-dir backend --port 8031
```

Extension Development Host self-test (a throw-away VS Code profile, quits when done; `ADAPTAI_SELFTEST_TOKEN` is a token made in the app):

```bash
ADAPTAI_SELFTEST=1 ADAPTAI_SELFTEST_REPORT=/tmp/report.jsonl ADAPTAI_SELFTEST_TOKEN=<token> \
  Code.exe --user-data-dir /tmp/ud --extensions-dir /tmp/ex --extensionDevelopmentPath <this folder>
```

**The long self-test** (`src/selftest.ts`) runs checks inside a real VS Code window against a real backend and a local model: chat, Stop and Retry, code in the message, analysis, project context, the Coach in the editor (Apply and Dismiss), ten ways to ask for, accept, reject or lose a change, and the backend address checks. Add `ADAPTAI_SELFTEST_LONG=1 ADAPTAI_SELFTEST_E2E=1 ADAPTAI_SELFTEST_FOLDER=<an empty folder to use as the workspace>` to the command above, open that folder as the workspace, and start the backend with `ADAPTAI_LMSTUDIO_MODEL=<the loaded model>`. It writes one JSON line per check to `ADAPTAI_SELFTEST_REPORT`. It does not click inside the AdaptAI page (see `test/*.browser.cjs`).

Run it: open this folder in VS Code and press F5. Package: `pnpm package` makes `adaptai-<version>.vsix`; install with `code --install-extension`.
