# Metrics: what the product shows, how it is computed, and what still needs people

Prepared with AI assistance (Claude, Anthropic); human review pending. Branch
`agent/progress-surface-filter`, not yet reviewed or merged.

Rule for every figure here: it is shown only when it was measured, with the sample behind it. No
figure is estimated from nothing, and a missing figure is never written as zero.

## What the user sees (web app and VS Code)

| Figure | Computed from | Shown when | Route |
|---|---|---|---|
| Level, radar, patterns | Analysed tasks; filter by source (web, VS Code) and range | 5 tasks for a level | `GET /api/progress/indicators?surface=` |
| Tasks solved | "Did it solve it?" answers in the range | A percentage from 5 answers; below that "x of y" | same |
| Solved when following the recommendation, and with another model | The same answers, split by whether the model used was the recommended one | A percentage from 5 tasks in that group; below that "x of y" | `GET /api/progress/outcomes` |
| Estimated savings (FR-30, L7) | Provider-reported tokens of the user's completed analysis and chat calls, priced at catalogue prices and on the frozen top model | Switched on, 5 calls, every call priced | `GET /api/progress/savings?surface=&days=` |

Limits to keep in the wording:

- Solved rates are the user's own judgement, and following a recommendation is not proof it was right.
- A task counts as VS Code only when it was made with a personal API token.
- The savings follow `docs/ws5/m4-savings-method.md`, steps 3, 4 and 6, without the quality check:
  catalogue prices of one date (not what the user paid), the same tokens on both sides, and no check
  that the cheaper answer was good enough. It is **not** the KR1.2 result.
- One call without token counts or price leaves no ratio (method, "incomplete"). A model outside the
  catalogue therefore hides the figure; the team may want a narrower window or more cards.

## Defects found and fixed on this branch

| Defect | Effect | Fix |
|---|---|---|
| `scripts/measure_models.py` made a new event loop per call and reused the provider client | Seen with LM Studio on Windows: every second call failed and was graded as a wrong answer, so levels came out too low. Measurements made with it should be repeated | One loop per run; test |
| `scripts/measure_models.py` graded an empty answer as wrong | A model that spends its output budget reasoning looks less capable, with no warning | An empty answer counts as an error of the run; test. Repeat such a run with a larger `--max-tokens` |
| The app's own evaluation graded an empty answer as wrong | The same, for the levels that drive recommendations | An empty answer is an error of the run (`provider_output_truncated`) and a failed call no longer counts in the level; a run with too many errors gives no levels; tests. Levels already stored were not rechecked |
| Graders missed curly apostrophes, "not able to", "14⅓" and special spaces; a tool call refused by Groq counted as wrong | `gpt-oss` models came out far below what they answered | Answers are normalised, the refused call is graded; tests. Results in [model-evaluation.md](model-evaluation.md) |
| The VS Code extension treated a percentage of 1 or less as a fraction | An agreement of 1% was written as 100% | Values from 0 to 100 are written as they are; test |
| The group cost left out calls without a price or token count without saying so | A low cost could look like a cheap week | `unpriced_calls` in the figures, written on the web and VS Code tiles |
| "Resolved" for a group meant solved at the first try, while "Tasks solved" for a person includes solved after refining | The two figures could not be compared | The group figure is labelled "Solved at once", with "after refining" next to it |

## Switching the savings on: a decision first

`ADAPTAI_MY_SAVINGS` is `false` by default and should stay so until this is decided. The Privacy
Policy (section "Model calls linked to you") gives that link one purpose: group totals for managers.
Showing a person their own cost is a new purpose. Needed: the Architecture Owner and the privacy
owner accept it, and the policy gains a sentence such as (draft, not applied):

> We also use these records to show you, and only you, an estimate of what your own calls cost
> compared with a larger model.

That is a new policy version, so users accept it again. The code does not change the policy.

## Recommendation and model levels

Unchanged rule (ADR-014 D4): the cheapest model that covers every need. One addition: when no model
covers the task and the chosen one is rated exactly like another, the analysis now says that price
decided between them.

Found on 8 Dec by running the rule over all 243 combinations of needs with the two Groq models and
**no stored measurement**: both come out at level 1 on every capability from the public ranking, so
`openai/gpt-oss-120b` is never chosen over `openai/gpt-oss-20b`. The tie-break was not changed: with
identical ratings there is no evidence that the larger model is better. The fix is evidence (step 1
below). Whether production already has stored measurements was not checked.

The whole picture of model evaluation, the judge and the open decisions: [model-evaluation.md](model-evaluation.md).

## Quick model check (the person judges)

Web: LLM config, "How your models were evaluated", **Try it yourself**. VS Code: Models, **Try it
yourself**. Five tasks, one per capability at level 2. The person reads each answer and says good,
not good or can't tell, and only then sees the automatic verdict.

It is a first impression, not a measurement:

- levels only 1 or 2, only when all five are judged good or not good;
- only for the person who judged, and used only when the model has **no other source** of levels
  (calibrated, measured, catalogue, LMArena, Artificial Analysis and same-family all come first);
- one answer per task and one judgement per answer; at most 10 checks per person per day.

| Route | Does |
|---|---|
| `GET /api/model-checks` | The person's checks |
| `POST /api/model-checks` | `{configuration_id, model?, allow_external}`: five tasks, no model call yet |
| `POST /api/model-checks/{id}/tasks/{n}/run` | One model call; the answer is returned and **not stored** |
| `POST /api/model-checks/{id}/tasks/{n}/verdict` | `{verdict: good, bad or unsure}` |
| `DELETE /api/model-checks/{id}` | Delete a check |

**For the Architecture Owner, before merging:** a new table (`model_checks`, migration 022: task
ids and verdicts), a new level source in the recommendation (the weakest one), and model calls
started by a person on the configured key, including the project's server models (at most 50 calls
per person per day). The privacy owner should say whether the Privacy Policy needs to name the
verdicts. Local models that run through the VS Code relay were not tried with the check.

## A larger measurement suite

`measure-suite-1` has 4 tasks per capability and level, sometimes four copies of one problem, so
one cell can measure a single skill and two slips lose a level. `measure-suite-2` keeps those 60
and adds 4 tasks of another kind per cell (120). It runs only in the script, for local models:

```bash
uv run python scripts/measure_models.py --lmstudio <model id> --suite 2 --max-tokens 8192
```

The app uses `measure-suite-1.1`: the 60 tasks of suite 1 with the fixed graders. Levels measured
under the old name are not read any more, and `scripts/apply_measurements.py` refuses old runs.
Moving to suite 2 is a team decision (every model
would be measured again, and ADR-014 D11 asks for an evaluation).

## What still needs people or keys (nothing here was run)

No result exists yet for the assessor's accuracy, KR1.1 or KR1.2. In order:

1. **Measure the models** (needs `EVAL_GROQ_API_KEY`, never the production key; synthetic tasks):

   ```bash
   uv run python scripts/measure_models.py --card gpt-oss-20b
   uv run python scripts/measure_models.py --card gpt-oss-120b
   uv run python scripts/apply_measurements.py
   ```

   A new catalogue version is a team decision (ADR-014 D11) and needs an evaluation.

2. **Labelled 20-task set** (M1): two people label `docs/ws5/m1-labelling-sheet.csv` on their own,
   then:

   ```bash
   uv run python scripts/labelled_set.py agree sheet-A.csv sheet-B.csv
   uv run python scripts/labelled_set.py build sheet-A.csv sheet-B.csv --resolutions resolutions.json
   ```

3. **Evaluation run and baseline** (M3, M5), after step 2:

   ```bash
   uv run python scripts/run_quality_eval.py run --provider groq --model openai/gpt-oss-20b --set backend/eval/quality/tasks-2.json --repeats 3 --answer-tokens
   ```

4. **Blind review** (M2, M6, KR1.1), 2 or 3 people from outside the team:

   ```bash
   uv run python scripts/blind_review.py export <run report> --seed 2026
   uv run python scripts/blind_review.py score <packet.json> R1=r1.csv R2=r2.csv
   ```

5. **KR1.2** (M4, M7):

   ```bash
   uv run python scripts/savings.py <run report> --review <score.json>
   ```

## Manual test (G2)

1. Start with `ADAPTAI_MY_SAVINGS=true` in `.env` on a **local** stack only.
2. My progress: choose **From** (web, VS Code, both) and check the task counts.
3. Answer "Did it solve it?" on fewer than 5 tasks: counts, no percentage. From 5: percentage.
4. With a real model, send 5 chat messages: the savings card shows a percentage, the two costs, the
   reference model and the price date. With the demonstration provider there are no calls to price.
5. In VS Code, signed in with a personal token against the same backend, the Progress tab shows the
   same figures and the IDE filter works.
