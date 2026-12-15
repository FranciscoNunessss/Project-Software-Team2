# Privacy Policy 1.0 against the ADRs (plan task P3)

29 November 2026. Prepared with AI assistance (Claude, Anthropic); human review pending. Compares
`frontend/src/content/privacy-policy.md` with the ADRs in this repository. **ADR-005 is in Drive,
not in the repository, so it was not compared**: the Architecture Owner or the PO must check it
(see line 1). This is not legal advice.

| # | ADR says | Policy says | Result | Action and owner |
|---|---|---|---|---|
| 1 | ADR-005: team data only in aggregate; no task text stored (Drive, not read) | Opt-in task text exists (section 4); group totals and an opt-in individual view (4.2) | **Cannot be confirmed.** Decision pack A1 already says production stores opt-in text while ADR-005 says it does not | AO: accept A1 and record ADR-016 as the amendment of ADR-005 |
| 2 | ADR-014 D9 (revised) and D12: feedback per task, answer can be changed, no text with it | Task feedback row: no free text, and the number of changes | Matches (the number of changes was added) | None |
| 3 | ADR-014 A11: the assessor is "Groq first, the next server model if it is limited" | Names only Groq as the project-provided model | **Mild mismatch.** Any fallback provider is missing | PO and AO: name the fallback provider(s) when decision A7 (second server model) is taken |
| 4 | ADR-016 rule 4: individual view only with consent, per group, off by default, revocable; status Proposed and behind a flag until the client answers D1 | 4.2 says the same and that it exists only where the project has switched it on | Matches, but conditional | If the client answers no to D1: remove the individual-view bullet, its legal-basis line and its rights row |
| 5 | ADR-016 rule 3: minimum 5 contributing members | "at least five contributing members" | Matches. A test ties the policy to `MIN_GROUP_SIZE` | None |
| 6 | ADR-016 rule 6: managers never see text, files, code, chats or the Coach rewrite | 4.2 "Never shown to managers" | Matches | None |
| 7 | ADR-016 rule 7: closed weeks are frozen | Not mentioned | Not promised, so no mismatch. Frozen weeks need real records (T2 on real data) | WS3: add a sentence if it ships |
| 8 | ADR-013: personal tokens stored as a hash, 90 days by default, revocable, no telemetry | 4.3 and section 8 | Matches | None |
| 9 | ADR-013 e and E2: text leaves the editor only on an action; secret files never sent | 4.3 | Matches | None |
| 10 | ADR-015: a request for a model on the user's own computer passes through the backend to the extension | Local-model bullet in section 5 | Added in this change | None |

## What the policy cannot cover yet

- **Token metering (I2, contract C1)** and **Coach-use records (E0b, `coach_uses`, `analyses.surface`)**
  are not on develop. The policy still says nothing the Prompt Coach receives or returns is stored or
  logged. Once E0b merges, that sentence is wrong. **Raise the policy to 1.1 in the same pull request
  that adds either**, so every user is asked to accept it again.
- The policy is version 1.0 because nobody has accepted a 1.0 yet (the acceptance record is not on
  `main`). If any version is accepted before this is merged, raise it to 1.1 instead.

## For the professors, not for an AI to settle

- Whether an organisation that uses Team Scope is a controller of its members' data in its own right
  (and AdaptAI a processor), or whether the project is the only controller.
- The legal basis for showing group totals to managers (the policy says legitimate interests with the
  minimum group size as a safeguard).
- The privacy contact is a personal Gmail address, and the controller is described as "the project
  team, ISEC". A shared mailbox and the institution's name would be safer (decision pack C1, C2).
- The hosting regions in section 5 (Supabase West Europe, Render Frankfurt) must be read from each
  dashboard before release (decision pack C4).

## Update, 15 December 2026

The policy has moved on since this review: version 1.0 (17 Nov), then 1.1, and **1.2 on 15 Dec 2026**
(chat messages and answers are kept with each chat; new browser storage listed in section 8). The text in the
app, `frontend/src/content/privacy-policy.md`, is the source of truth, and its section 13 says what each
version changed. Every user accepts the current version again at the next visit. The items above marked as
decisions (privacy contact, controller name, hosting regions) are still open for the Product Owner.

