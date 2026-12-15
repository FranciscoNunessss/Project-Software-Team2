# Privacy Policy

**AdaptAI · Version 1.2 · Last updated: 15 December 2026**

## 1. Introduction

AdaptAI is a student software project (Software Project 2026/27, Team 2, ISEC, Portugal) that recommends a suitable AI model for a given task, lets you run that task in a chat, and helps you build better prompting and model-selection habits over time.

This policy explains what personal data AdaptAI processes, why, who receives it, how long it is kept, and how you can exercise your rights under the General Data Protection Regulation (EU) 2016/679 ("GDPR"). We have written it to be read by users, not only by lawyers.

## 2. Data controller and contact

- **Controller:** the AdaptAI Team 2 project team, ISEC, Portugal.
- **Privacy contact:** [maximcapinus@gmail.com](mailto:maximcapinus@gmail.com). Please write to this address for any request or question about your personal data.
- **Data protection officer:** none has been appointed, because AdaptAI does not carry out the large-scale or systematic monitoring that requires one. The privacy contact answers data protection questions.

## 3. Summary

- **Metadata by default.** We store complexity scores, the model recommended, the model you chose, and timestamps. We do not store the text of your tasks unless you switch that on. The exception is the chat: the messages you send there, and the answers, are kept with the chat so you can see its history, until you delete the chat or your account (section 4).
- **You are in control.** Saving task text, saving and using memory, and automatic learning suggestions are all off until you enable them in Profile. You can disable each of them again at any time.
- **Data leaves the service only on request.** Your task or chat text is sent to a model provider only when you press **Analyse** or **Send**, and only to the provider you selected.
- **No selling, no advertising, no tracking.** We do not sell personal data, display advertising, or use analytics or advertising trackers.
- **No model training.** We do not use your data to train any AI model.
- **We assess how you ask, not what you ask.** AdaptAI scores how clearly each request is framed and shows you patterns and advice. It keeps scores, levels and counts, never the text of your requests. You can pause this, start over, or remove a task from it at any time (section 4.1).
- **Managers see groups, not people, unless you say yes.** If you join a group, its managers see totals only for groups of at least five contributing members. They see you individually only if you opt in, and you see exactly what they see (section 4.2).
- **Your rights are available in the app.** You can export your data, delete most of it, or delete your whole account yourself (see section 9).

## 4. Personal data we process

| Data | When it is processed | Purpose |
| --- | --- | --- |
| Email address and password | You create an account | To authenticate you. Passwords are stored only as a salted hash (local accounts) or are managed by Supabase Auth (cloud accounts). |
| Sign-in session | You sign in | To keep you signed in (see section 8). |
| Policy acceptance: the version you accepted and the time | You accept this policy | To be able to show that you were informed and, where consent is needed, that you gave it. |
| Complexity scores, recommended model, chosen model, completeness, timestamps and opaque session labels | Each analysis | To show your progress and compare your choices with the recommendations. |
| Task feedback: verdict (resolved, resolved with refinement, not resolved, skipped), optional reason from a fixed list, model identifiers, and numeric levels and counts of answers, retries and stops, and how many times you changed your answer | You give feedback on a task | To improve recommendations and your learning dashboard. This record contains no free text. |
| Learned memory: derived profile values and tier choices | Only if **Save memory** is on | To personalise later recommendations. |
| Preferences you type in Profile | Only if you save them | To tailor explanations to you. Please do not enter sensitive information. |
| Task text, extra context and the AI's full assessment response | Only if **Save task text and AI responses** is on | To let you review them and, if **Use memory** is also on, to reuse up to five short excerpts. |
| Chat messages and model answers | While the chat exists | A chat cannot display its history otherwise. Deleting the chat deletes these messages. |
| Model configurations and provider API keys | You add them in LLM config | To call the provider you chose. Keys are stored encrypted. |
| Personal API tokens (stored only as a hash) | You create one in Profile | To let tools such as the VS Code extension sign in as you. You can revoke a token at any time. |
| Prompt Coach setting | One on/off value | To remember whether you want the Prompt Coach. |
| Prompt Coach use: for each task you ask it about, the mode (tips, edits or rewrite), how many points it worked on, whether you asked from the web app or VS Code, and whether you applied or dismissed the proposal | You ask the Prompt Coach for tips | To show in My progress, and to managers only as group totals (section 4.2), whether the Coach helps. No text is stored. |
| Where each task was analysed: the web app or VS Code | Each analysis | To split your progress, and group totals, between the web app and the IDE. Taken from how you signed in (a personal API token means VS Code). |
| Model calls linked to you: for each call AdaptAI makes to a model while you are signed in, a link to the call's record (model, tokens, timings), whether it came from the web app or VS Code, and which feature made it (analysis, Coach, Educator, chat, dispute, evaluation or other) | Each model call made while you are signed in | To show the managers of your groups the group's real tokens and estimated cost, only as group totals (section 4.2). No text is stored. |
| Request-quality scores: seven scores (0, 1 or 2) for how you described a task, with a short code for each reason | Each analysis, when the request assessment is switched on | To show how your requests change over time and to give advice (section 4.1). No text is stored. |
| Learning record: your levels and patterns (calculated from your scores and choices), the Educator hints you dismissed, your weekly goals, achievements, the tasks you removed from learning and whether learning is paused | While you use My progress | To show your progress and coach you. Levels and patterns are calculated when you open the page and are not decisions about you. |
| Score disputes: the dimension, whether the score was raised, and the score before and after | You dispute a score | To record the outcome. The passage you point to is not stored. |
| Request fingerprint: a salted hash of the request, with its salt | Each assessed request | To prove that a disputed passage comes from that request without storing the request. Deleted after 24 hours. |
| Organisations, groups, roles, invite links (stored only as a hash) and, if you opt in, your consent to be seen individually | You create or join an organisation or group | To run Team Scope (section 4.2). |

Please do not enter passwords, API keys, health data, financial data or other sensitive personal data in tasks, chats or preferences.

### 4.1 How AdaptAI assesses how you ask

When you analyse a task, AdaptAI also scores seven parts of how the request is written: objective, context, constraints, risks, open points, success criteria, and audience and format. The scores come from the same model call as the analysis, so no extra text is sent. Only the scores and a short code for each reason are stored.

- **Levels, patterns and advice.** From your last scores and choices, AdaptAI calculates a level for each part and finds patterns, for example "you often leave out success criteria". It shows hints, a weekly goal and achievements. Achievements reward quality, never the number of tasks. Everything is advisory.
- **Disputing a score.** You may point to a passage of your request and ask for a score to be raised, within 24 hours and up to five times a day. The request and the passage are sent to a model to judge. Neither is stored. AdaptAI keeps a salted hash of the request for 24 hours so it can check that the passage comes from it, then deletes the hash. If the model that analysed the task is outside AdaptAI's own, you are asked to confirm first.
- **Your control.** In My progress → **Your learning data** you can pause learning (new tasks do not count), or **Start over** (this deletes your scores, disputes, goals, hints and exclusions). You can also remove a single task from your learning. If your organisation's admin has switched pausing or starting over off, the page tells you so.

### 4.2 Teams and managers

An organisation has admins. A group has managers and members. You join a group through a single-use invite link that an admin gives you, and you can leave at any time.

- **Totals.** Managers see group totals only: usage, estimated cost, resolved rate, how often recommendations are followed, and trends. A week or a group with fewer than five contributing members shows no numbers, and the groups of a manager are never compared below that size.
- **Download.** Managers and admins can download the same totals as a CSV file, one row per week. The file holds no member names, emails, ids or text, and a week with fewer than five contributing members has no numbers in it.
- **You, individually.** A manager sees your levels, radar and patterns only if you opt in for that group, on the Team page, with the switch **Share my learning with the managers of** your group. It is off until you turn it on. The individual view exists only where the project has switched it on; until then managers see group totals only. You can withdraw at any time, and the data is hidden from the next request. You always see exactly what your managers see about you.
- **Never shown to managers:** the text of tasks, prompts, files, code or chats, or your Coach rewrites.
- **Admins** can also switch pausing learning and starting over on or off for the groups of their organisation.
- **Budgets.** Managers and admins can set a monthly budget for a group, in euros, tokens or both. The group's page then shows this month's spend against it, and its managers see a notice when the spend nears or passes the budget. The spend is a group total under the same five-member rule; the budget stores numbers only, nothing about any one person.
- Deleting your account removes your memberships, consents and invites.

### 4.3 The VS Code extension

Text leaves the editor only when you run an action (analyse, chat, suggest a change, Coach). The extension shows what will be sent before you send it. It never offers files that hold secrets by convention, such as `.env` or key files, and it warns you about text that looks like a key or password.

- **Selected code** is sent, with the file name, language and line numbers, to the model you chose. In a chat, the message is kept with the chat until you delete the chat, like any other message (section 4).
- **Project context.** An analysis also receives the language, framework and test runner of your project, taken from names in files such as `package.json`. No file content or package names are sent. You can turn this off with the setting `adaptai.projectContext`.
- **Personal API tokens** let the extension sign in as you. They are stored only as a hash on our side and in the editor's secret storage on your computer. They expire (after 90 days unless you choose otherwise) and you can revoke them in Profile.

## 5. Recipients and international transfers

Your task or chat text is sent to a model provider only when you press **Analyse** or **Send**. The recipient depends on the model you select:

- **Project-provided model (Groq).** Used for Auto mode, for the Educator's learning suggestions and, if you enable it, for automatic suggestions. Suggestions are generated from derived metadata (scores and choices), not raw task text, unless you have turned on both task-text saving and Use memory, in which case up to five short excerpts may be included.
- **Providers you configure yourself** (for example OpenAI, Anthropic or OpenRouter). Your task text, and your memory if enabled, is sent to the provider you chose and is governed by that provider's terms and privacy policy. You supply your own API key.
- **Assessment and disputes.** The request assessment runs in the analysis call, with the same provider. A score dispute sends the request and the passage to the model that analysed the task, after your confirmation if that model is external.
- **Local models (Ollama, LM Studio).** Processing takes place on the machine that runs the backend. Nothing is sent to a third-party service. If the model runs on your own computer and you reach it through the VS Code extension, the request passes through AdaptAI's backend to your own extension and to no one else.
- **Prompt Coach.** If you switch it on and request tips, the task text you are editing is sent to the same provider as your analysis. The text the Prompt Coach receives or returns is never stored or logged; only the use described in section 4 is kept.

**Infrastructure providers (processors)** that host or process data on our behalf in the hosted service:

| Provider | Role | Location |
| --- | --- | --- |
| Supabase | Sign-in and the PostgreSQL database | European Union (West Europe, Ireland) |
| Render | Backend | European Union (Frankfurt, Germany) |
| Netlify | Frontend (static files only; it does not receive your account data) | Global content delivery network |

In a local installation, everything runs on the machine operated by you or by the team.

Some model providers are located outside the European Economic Area, most commonly in the United States. Where you send data to such a provider, the transfer is made at your request and is subject to that provider's own safeguards, such as the European Commission's Standard Contractual Clauses or the EU–US Data Privacy Framework. We do not control how model providers retain or use data, so please choose your provider accordingly.

## 6. Legal bases (GDPR Article 6)

- **Contract (Art. 6(1)(b)):** providing your account and the core service you asked for.
- **Consent (Art. 6(1)(a)):** saving task text, saving and using memory, automatic suggestions, the Prompt Coach, and sending data to an external model provider. You may withdraw consent at any time in Profile. Withdrawal does not affect processing carried out before it.
- **Consent also covers** your individual view for the managers of a group (section 4.2), which you can withdraw at any time.
- **Legitimate interests (Art. 6(1)(f)):** keeping the service secure, retaining non-text technical metadata about model usage for reproducibility, and showing group totals to the managers of your group. For group totals the safeguards are the minimum group size of five and the fact that no text is ever shown. We have weighed these interests against your rights and consider the impact on you to be low.

## 7. Retention

- **Sign-in sessions** expire after 7 days by default.
- **Account and usage data** is kept until you delete it or delete your account. Inactive accounts are not deleted automatically at present. If we introduce automatic deletion of inactive accounts (we expect 24 months without use), we will email you before deleting anything and update this policy first.
- **Request fingerprints** (section 4) are deleted 24 hours after the analysis. **Invite links** expire after at most 30 days and are shown only once.
- **Learning data** (scores, disputes, goals, hints) is kept until you press **Start over**, delete the task or delete your account.
- **Model calls linked to you** are kept until you delete your usage history or your account. The record of the call itself (model, tokens, timings) stays, with nothing that links it to you.
- **Account deletion** removes your account and all data linked to it from the live database straight away.
- **Backups and exports.** Deleting data removes it from the live database. Database or provider backups, and copies you have exported yourself, may still contain earlier data until they expire under the provider's schedule. We do not promise erasure from backups.

## 8. Cookies and browser storage

- **Sign-in cookie** (strictly necessary; HttpOnly; SameSite=Lax) in local mode. In cloud mode, the Supabase session token is kept in your browser's storage.
- **Preference storage** in your browser: your chosen colour theme, the last page you viewed, a timestamp used to refresh the progress page across tabs, and a flag saying that this browser has signed in before (to greet you with "Welcome back").
- **Tab storage** (cleared when you close the tab): a one-time notice after you delete your account and, if your session expires while you are typing, the unsent message, so it is back in the message box after you sign in again.

We do not use analytics, advertising or tracking cookies. Because the items above are strictly necessary or purely functional, we do not show a cookie banner.

## 9. Your rights

Under the GDPR you have the following rights. This table shows how to exercise each one.

| Right | How to exercise it |
| --- | --- |
| Access and portability (Arts. 15 and 20) | My progress → **Export** (a JSON file with preferences, coaching and sessions). |
| Rectification (Art. 16) | Edit your preferences in Profile. |
| Withdraw consent (Art. 7(3)) | Turn the relevant switches off in Profile. |
| Erasure of learned memory (Art. 17) | Profile → **Clear learned memory**. |
| Erasure of saved conversation text and generated coaching (Art. 17) | Profile → **Delete saved conversations**. |
| Erasure of one session (Art. 17) | My progress → delete the session. |
| Erasure of all usage history (Art. 17) | My progress → **Delete**. Your account, preferences and LLM configurations remain. |
| Erasure of your account and all data (Art. 17) | Profile → **Delete my account**. This deletes the account and everything stored for it in AdaptAI. All your sign-ins on every device stop working. Where you sign in through the hosted sign-in service, the sign-in itself (email and password) is held by that service: it is deleted as well when the installation is set up for it, and otherwise the app tells you right after the deletion that it was kept, and you can email the privacy contact to have it removed. Backups are not erased (section 7). |
| Erasure and restriction of your learning data (Arts. 17 and 18) | My progress → **Your learning data** → **Pause learning** or **Start over**; or remove one task from your learning. |
| Withdraw the individual view for managers (Art. 7(3)) | Team → your group → Sharing → untick **Share my learning with the managers of** your group. The page shows what managers see before you decide. |
| Restriction, objection and other questions (Arts. 18 and 21) | Email the privacy contact. |

We aim to respond to requests within one month. You also have the right to lodge a complaint with a supervisory authority: in Portugal, the Comissão Nacional de Proteção de Dados (CNPD, [cnpd.pt](https://www.cnpd.pt)), or the authority of the country where you live or work.

## 10. Automated processing

AdaptAI uses AI models to produce recommendations and suggestions. Levels, patterns, hints and score judgements are advisory only: no one, including a manager, receives a decision about you from them. They do not produce legal or similarly significant effects on you, and you decide which model to use and whether to follow a suggestion.

## 11. Security

We protect personal data with technical and organisational measures, including salted password hashing, encryption of provider keys, per-account access checks on every request, and HTTPS in deployed environments. No system is completely secure, so please use a strong and unique password.

If a personal data breach is likely to put your rights at risk, the privacy contact will notify the CNPD within 72 hours of becoming aware of it (GDPR Art. 33) and will tell affected users without undue delay when the risk to them is high (Art. 34).

## 12. Children

AdaptAI is not intended for anyone under the age of 16, and you confirm that you are at least 16 when you accept this policy. If you believe a child has provided personal data, contact the privacy contact and we will delete it.

## 13. Changes to this policy

We will update this page whenever the product or its data handling changes, and we will revise the version and date at the top. When a change is material, the app will ask you to read and accept the new version before you continue, and we will keep a record of the version you accepted and when. Until you have accepted the current version, the service refuses data requests, including those from tools that use your personal token, such as the VS Code extension; accepting in the browser lets them work again.

**What changed in version 1.2 (15 December 2026):** section 3 now says that chat messages and answers are kept with each chat until you delete it or your account; section 8 lists the new browser storage items above. Nothing else changed in what we collect or who receives it.
