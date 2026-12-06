# WS2 (IDE): what was done from 20 to 24 November 2026

A summary, by topic, of everything that went into PR #85 (`feature/ide-newfeatures`) since its first version. Everything is in `vscode-extension/` and `docs/`; the backend was not changed. The requirements and tests for each point are in `docs/vscode-extension.md`.

Method followed for every feature: requirement written first, then the test seen failing, then the code, one commit per feature.

## 1. Code assistant in the chat (20 Nov)

* **Selection in the chat** (`04354dc`): the Selection button sends the code selected in the editor with the message. If it is on and nothing is selected, nothing is sent and the box says why.
* **Suggest a change** (`04354dc`): the user describes a change and the model proposes new lines for the selected code.
* **Chat buttons, offline message, clean titles** (`508be2c`, `dc64887`, `71e5aa5`): fixes that came out of the first real-window run.
* **Stability** (`038517e`, `bb9e5e7`, `e0c7902`): the page no longer scrolls down by itself while you read; "My progress" says when the backend fails; the model list, the Coach and the chat list open again; the model settings no longer have "Use for chat".
* **Chat tabs and cache** (`79813d6`, Francisco, merged in `9b7c13e`): tab content is kept when the chat updates.

## 2. Reviewing a change in the VS Code diff (E1)

* **Decision** (`38a7e57`): the proposal is no longer written into the file with red and green marks. It opens in the VS Code diff editor (the file on the left, the proposal on the right) and the file changes only on Accept.
* **Accept** is one single `WorkspaceEdit`, so one Ctrl+Z undoes it. Line endings (CRLF) are kept. **Reject** closes the diff and changes nothing.
* **Accept finds the place** (`daf4800`, APP-03): if lines were added or removed above the selection, Accept still applies to the right code, as long as that code appears exactly once. A real defect, found by the long self-test (C09).
* **Ask again** (`18a11ae`, APP-07): if the code changed after the proposal, nothing is applied and a button asks the question again with the instruction already filled in.
* **Measurement** (`cd3d640`): 10 sample change requests and a runner that measures a model. In 5 runs with the local model: 48 of 50 answers well formed, 45 of 50 with the requested change made. Only one model was measured.

## 3. Privacy of what leaves the machine (E2)

* **Preview** (`906000c`, SEL-08): a line above the box says what will be sent, and "Show" opens the exact text before you press Send.
* **Files that hold secrets** (`a785160`, SEL-09): code in `.env`, keys, `.npmrc` and similar files is never offered or sent. The Selection button shows nothing and Send says why.

## 4. Project context in the analysis (E4)

* `6fd5863` (PRJ-01 to PRJ-03): the language, framework and test runner of the project are read from the manifest files (`package.json`, `requirements.txt`, `pyproject.toml`, `go.mod`, `pom.xml`...) and go as one short line in the task context of the analysis. Only names from a fixed list leave the machine, never file content or package names. It is turned off with `adaptai.projectContext`.

## 5. Prompt Coach (IMP-01 and IMP-02)

* **Apply and Dismiss** (`5d5ae21`): buttons on the "Improve the prompt" diff.
* **One thing** (`400f745`, IMP-02): the Coach and Improve became the same feature. Ctrl+K Ctrl+E asks Rewrite, Edits or Tips (the last one used comes first), reuses the analysis of the same text, and Tips does not touch the file. The separate Improve prompt button was removed.

## 6. How you described the request (E5)

* `967040a` (RQ-01 to RQ-04): when the backend sends `request_quality` (WS4, rubric 2.2), the analysis shows "How you described it": one row per part (objective, context, constraints, risks, open points, success criteria, audience and format) as Missing, Partial or Clear, with the reason, plus the Educator hint. It appears in the Analysis document and in the chat panel. If the backend does not send it, nothing is shown. Rubric 2.2 is not active yet, so it is not visible today.

## 7. Proposal for E0 (a proposal only)

* `304718f`, `docs/ide-e0-proposal.md`: the WS4 PRs (#91 to #95) have no C1/C2 contract and no endpoint that receives events. The smallest proposal is a `surface` column on `analyses` (derived from how the caller authenticated, not from a client field), a `coach_uses` table with no text, and a `PUT` for "accepted". Nothing was implemented. Decisions are needed from Ricardo (WS4), the Architecture Owner and Fishcake99 (WS3).

## 8. Tests

* Unit tests with a stand-in for VS Code; today **288 pass, 0 fail** (11 skipped), plus the three page tests in Chromium.
* **Self-test in a real window** (`src/selftest.ts`, development only, enabled by `ADAPTAI_SELFTEST*`): it runs inside a VS Code window with a clean profile, with a local backend and LM Studio. The last long run passed 38 of 39; the failure was a 502 from the backend on the analysis (the model did not follow the structured format). It covers chat, analysis, the Coach, 11 change requests, and renaming and deleting a chat (`ce9ef6c`, `4b4f653`, `7b9d770`).
* **Codex runs** (`5b03290` to `101333d`): three real-window runs. The fourth was cancelled and replaced by José's manual test and the long self-test.

## 9. Review of the PR and fixes of 24 Nov

The four points of the review were confirmed in the code and fixed, each with the test written first:

1. **Old diff left open with an empty right side** (`bb24c4c`): a second proposal in the same file left the tab of the first one open against an empty text. Now the tab of the proposal that leaves is closed; Accept and Reject close the tab of their own proposal and no longer depend on it being the active editor.
2. **Failed write** (`bb24c4c`): Accept no longer discards the proposal before `applyEdit`. If the write fails, the diff stays open and Accept can be tried again.
3. **False positives in project detection** (`0e11820`): `flask-cors`, `django-filter` or `spring-*` no longer mark Flask, Django or Spring. `pyproject.toml` is read by exact name (PEP 621 lists and Poetry tables).
4. **Self-test in the `.vsix`** (`f468283`): `dist/selftest.js` is no longer packaged and is loaded with `import()` only when the self-test runs; a test (`packaging.test.js`) checks both.

## 10. Documentation

* Drive documents EXT-09 to EXT-12 (requirements, architecture, tests, user manual) updated on 24 November with everything above.
* The "For the PO and for reviewers" comment on PR #85, with the decisions and what was left out.

## Not done yet

* **E0**: a proposal only; it waits for decisions from WS4, the Architecture Owner and WS3.
* **E3 and E6 (Plus)**: not started.
* **G2 and G3 reviews**: pending.
* **Entry in the AI change log**, and the report `docs/ide-estado-real-20-nov-2026.md`, which still has outdated sentences.
