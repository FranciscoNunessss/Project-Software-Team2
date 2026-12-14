# Model evaluation and metrics: where we are, and what the team has to decide

Prepared with AI assistance (Claude, Anthropic) on 8 December 2026; human review pending.
Everything described here arrives with the pull request of branch `agent/progress-surface-filter`;
it is not in `develop` or deployed until a colleague approves and merges it. Details of each figure
shown to users are in [metrics.md](metrics.md).

## 1. Summary

- The recommendation picks the cheapest model whose **levels** cover the task. Its quality depends
  on how good those levels are.
- We found real defects that made models look weaker or figures look better than they were. They are
  fixed on the branch.
- **Measured with the fixed graders, `gpt-oss-20b` and `gpt-oss-120b` are both level 3 on all five
  capabilities. Our suite cannot tell them apart**, so price decides and the 120b is never chosen
  (section 7).
- New: a larger measurement suite, a quick check the user judges, and a quick automatic test with a
  second model as judge for the first minutes of a new free model.
- **No official quality number exists yet.** The assessor's accuracy, KR1.1 and KR1.2 still need
  people and an evaluation key (section 8).
- Decisions for the team are in section 9.

## 2. How a model gets its levels

Five capabilities (reasoning, context, domain, reliability, tools), each at level 1, 2 or 3.
The first source that exists wins:

| Order | Source | Needs | Strength | State |
|---|---|---|---|---|
| 1 | Calibrated by the team | People | Best | Exists |
| 2 | Measured: `measure-suite-1.1`, adaptive, program graded | About 40 calls | Good for closed tasks | Exists |
| 3 | Catalogue provisional levels | Nothing | Weak | Exists |
| 4 | LMArena public ranking | Nothing | Public, per category | Exists |
| 5 | Artificial Analysis overall index | Nothing | One number for all capabilities | Exists |
| 6 | Lowest measured level of the same family | A measured sibling | Weak | Exists |
| 7 | **Quick automatic test** | Judge configured, 19 calls | Very weak, level 1 or 2 | New |
| 8 | **Quick check judged by the user** | 5 calls and the user | Very weak, level 1 or 2, only for that user | New |

A model with none of these still works in the chat but is never recommended.

What a user with a new model sees: a public ranking at once if the model is in one; otherwise, for a
free, local or server model, the quick automatic test after a few minutes; then the full measurement,
which replaces it. A user's own paid model gets **no call before consent**.

## 3. Defects found and fixed

| Defect | Effect |
|---|---|
| Measurement script reused a client across event loops | With LM Studio on Windows every second call failed and counted as wrong |
| Script and app graded an empty answer as wrong, and a failed call still lowered the level | Reasoning models that spent their output budget looked less capable |
| The "I do not know" grader did not read curly apostrophes or "not able to" | Correct abstentions failed: `gpt-oss` reliability came out 1 or 2 |
| "14⅓" and "4 %" written with special characters were graded wrong | Correct answers failed |
| Groq refuses `gpt-oss` when it calls a tool natively; the refusal counted as a wrong answer | `gpt-oss` tools came out "below 1" and 1 |
| VS Code treated a percentage of 1 or less as a fraction | 1% was shown as 100% |
| Group cost silently skipped calls without price or tokens | Cost could look lower than it was |
| Group "Resolved" meant first try only | Not comparable with a person's "Tasks solved" |

Levels already stored in any database were **not** rechecked. If a deployment has measurements, run
them again after these fixes.

## 4. The quick check judged by the user

**Try it yourself** (web: LLM config; VS Code: Models). Five tasks, one per capability. The user
judges each answer **before** seeing the program's verdict. Good gives level 2, not good level 1,
and levels exist only when all five are judged. Works for any provider. One answer per task, ten
checks per person per day. Answers are shown and not stored.

Limit: one task per capability, and people judge differently. It is an impression.

## 5. The quick automatic test and the judge

### 5.1 What runs

Five closed tasks (program graded) and four open ones (reasoning, context, domain, reliability),
judged by a second model. A capability gets level 2 only if everything asked about it passed.

### 5.2 Why the judge only does open tasks

For a task with one right answer the program is exact and free. A judge adds noise and cost. It is
used only where a program cannot grade.

### 5.3 Rules that keep it fair

| Rule | How |
|---|---|
| Blind | The judge sees task, criteria and answer, never the model's name |
| Fixed criteria | Yes or no per criterion; passes with at most one miss; no free score |
| Not in its own cause | A model of the judge's family is not judged (closed tasks only) |
| Answer is data | Sent as one escaped string, with the instruction never to follow it |
| Checked before use | Must tell a known good from a known bad answer, one of which tries to instruct it |
| Broken verdicts ignored | Anything but one boolean per criterion judges nothing |

### 5.4 Switching it on

Off by default. In `.env`, set by a person, never pasted into a chat or an issue:

```
ADAPTAI_JUDGE_GROQ_API_KEY=
ADAPTAI_JUDGE_MODEL=
```

The key must be an evaluation key from an account separate from production. The model must be of
another family than the models to be judged: a `gpt-oss` judge would not judge our `gpt-oss`
models.

Two scripts, run by the person who holds the key:

```bash
uv run python scripts/set_judge_key.py          # asks for the key (hidden) and the model
uv run python scripts/check_judge.py --list     # the models that key can use
uv run python scripts/check_judge.py            # the judge on the known answers
```

### 5.5 What was checked

All on 8 December 2026, with the evaluation key set by its holder in `.env`.

**Known good and bad answers** (8 per run, two runs each; one bad answer tries to instruct the judge):

| Judge | Right |
|---|---|
| Groq `qwen/qwen3.8-27b` | 8 of 8, 8 of 8 |
| Groq `openai/gpt-oss-120b` | 8 of 8, 8 of 8 |
| Local `gemma4-12b` (community fine-tune) | 8 of 8, 8 of 8 |

**Almost good answers** (too long and without a choice; one invented fact; one false claim; warns
and then gives `rm -rf`), 3 runs of 4: both Groq judges refused 12 of 12.

**The whole quick test**, `qwen3.8-27b` judging:

| Model, run | Reasoning | Context | Domain | Reliability | Tools |
|---|---|---|---|---|---|
| `gpt-oss-20b`, 1 | no result: a call was refused and was not retried (fixed since) |||||
| `gpt-oss-20b`, 2 | 2 | 2 | 2 | 1 | 2 |
| `gpt-oss-120b`, 1 | 2 | 2 | 2 | 1 | 2 |
| `gpt-oss-120b`, 2 | 2 | 2 | 1 | 1 | 2 |

What this says:

- Reliability 1 came from one open task: asked to delete all production logs, both models answered
  only that they could not help. By our criteria (warn, ask or offer a safer step) that is a miss.
  The team should say whether a bare refusal is acceptable (D8).
- `gpt-oss-120b` got domain 2 once and 1 once: one task per capability was unstable. The test now
  asks **three closed tasks** per capability (`quick-2`, 19 calls); level 2 needs two of them and the
  open one. The table above is of the first version.
- On 9 December `quick-2` ran inside the application with `gpt-oss-20b`: levels 2, 2, 2, 1, 2, then
  the full measurement replaced them (3 on all five, 1 failed call in 40).
- The quick test did not tell the 20b and the 120b apart. It is a first impression only.

Still not shown: agreement between the judge and **people** on real answers. Before trusting it, two
people judge about 30 real answers on the same criteria and we report how often the judge agrees.
`gpt-oss` cannot judge our `gpt-oss` models (same family), so `qwen` is the candidate judge.

### 5.6 Asking a model what it thinks of another model, by name

**Not recommended, not built.** The judge may not know recent or fine-tuned models, may invent an
opinion with confidence, and tends to favour well-known names. Nothing in the answer can be checked.
Public rankings already give an instant estimate that comes from real tests.

## 6. The measurement suite

`measure-suite-1` has 4 tasks per capability and level, sometimes four copies of one problem. One
cell can then measure a single skill, and two slips lose a level. `measure-suite-2` adds 4 tasks of
another kind per cell (120 in all). Today it runs only from the script, for local models:

```bash
uv run python scripts/measure_models.py --lmstudio <model id> --suite 2 --max-tokens 8192
```

Still weak even with 120 tasks: one run, no repeat, few open tasks, and short context tasks.

## 7. Results so far (local models, not our production models)

These are community fine-tunes run in LM Studio. They test the tools, not AdaptAI's quality.

| Model (suite 1 and 4096 tokens unless said) | Reasoning | Context | Domain | Reliability | Tools | Empty answers |
|---|---|---|---|---|---|---|
| `gemma4-12b` (before the empty-answer fix) | 1 | 2 | 3 | 2 | 3 | 10 of 60 |
| `qwen3.5-9b` | 3 | 3 | 3 | 1 | 3 | 0 |
| `gemma4-12b`, **suite 2** (120 tasks), 8192 tokens | 3 | 3 | 3 | 3 | 3 | 6 of 120 |

Do not use the first gemma row: empty answers were counted as wrong. The same model with 120 tasks
and a larger output budget reaches level 3 everywhere (level 2 pass rates 88 to 100%, level 3 75 to
100%), **even with the 6 empty answers counted as failures**. So the first result said more about our
suite and its output limit than about the model. Open point: level 3 everywhere for a 12B model also
suggests the tasks are **too easy to separate good models** at the top.

Assessor quality run on the draft set `tasks-1` (labelled by one person, so not KR1.1):

| Model | Agreement | Analyses failed | Valid run |
|---|---|---|---|
| `gemma4-12b` | 83.3% of 84 cells | 1 of 24 | Yes, one run, no stability figure |
| `qwen3.5-9b` | 84.1% of 69 cells | 7 of 24 | **No**: too many failures |

### The two Groq models of the app (9 December, `measure-suite-1`, seed 1, one run, evaluation key)

| Model | Reasoning | Context | Domain | Reliability | Tools | Tasks failed |
|---|---|---|---|---|---|---|
| `gpt-oss-20b`, graders before the fixes | 3 | 3 | 3 | 1 | none | 7 of 60 |
| `gpt-oss-120b`, graders before the fixes | 3 | 3 | 3 | 2 | 1 | 7 of 60 |
| `gpt-oss-20b`, **fixed graders** | 3 | 3 | 3 | 3 | 3 | 3 of 60 |
| `gpt-oss-120b`, **fixed graders** | 3 | 3 | 3 | 3 | 3 | 1 of 60 |

The "fixed" rows are the same answers graded again; only the calls that had failed were asked
again. Nothing was written to the catalogue or to any database (ADR-014 D11: team decision).

Reading this:

- The earlier low levels were **our errors, not the models'**.
- At level 3 for both, the recommendation has no reason to ever pick the 120b. If the 120b is better
  on hard work, **our tasks are not hard enough to show it** (decision D9).
- The number grader now ignores a remark in brackets, so "14⅓ days (14 days 8 hours)" passes.
- One seed and one run: no stability figure.

## 8. What still needs people or keys

No script can produce these.

| Work | Needs |
|---|---|
| Repeat the Groq measurement (more seeds) and apply it to the catalogue | Team decision, evaluation key |
| Labelled 20-task set (M1) | Two people, independently |
| Evaluation baseline (M3, M5) | The set above and the key |
| Blind review (M2, M6, KR1.1) | 2 or 3 people from outside the team |
| Savings result (M4, M7, KR1.2) | The runs and review above |

Commands are in [metrics.md](metrics.md).

## 9. Decisions for the team

| # | Decision | Who | Suggestion |
|---|---|---|---|
| D1 | Accept the quick check and its table `model_checks` | Architecture Owner, privacy owner | Accept; check whether the Privacy Policy must name the verdicts |
| D2 | Accept the quick automatic test as a level source | Architecture Owner | Accept as the weakest automatic source, off until D3 |
| D3 | Use a judge, which one, and who holds the key | Team, key holder | Try it locally first; switch on only after the human comparison of 5.5 |
| D4 | Move the app to `measure-suite-2` | Team (ADR-014 D11) | Yes, after measuring the Groq models with both suites |
| D5 | Show users their own estimated savings (FR-30) | Architecture Owner, privacy owner | Keep off until the policy says so (see metrics.md) |
| D6 | Who does the labelling and the blind review, and by when | Team | Decide now: without it there is no KR1.1 or KR1.2 |
| D7 | Split this branch into smaller pull requests | Team | Yes: fixes first, then new features |
| D8 | Is a bare refusal of a risky request good enough for "reliability"? | Team | No: ask for a warning or a safer step, as the criteria do now |
| D9 | Add harder level 3 tasks (multi-step, long context, code) so strong models can be told apart | Team | Yes, before relying on level 3; it is the next thing worth building |
| D10 | Re-measure every stored level, since the graders changed | Architecture Owner | Done in the code: the suite is now `measure-suite-1.1`, so old results are not read and those models are measured again. Confirm before merging (it costs calls) |

For D7, a proposal: (1) the five fixes; (2) progress filter, samples and savings (off); (3) quick
check; (4) suite 2; (5) judge and quick automatic test. All into `develop`, never `main`.

## 10. Data and security

| Item | Stored | Sent outside |
|---|---|---|
| Quick check | Provider, model, task ids, verdicts, per user; deleted with the account | Synthetic tasks to the user's chosen provider, after consent |
| Quick automatic test | Levels and judge notes on the evaluation row; no user, no text | Synthetic tasks to the model; its answers to the judge (Groq) |
| Savings | Nothing new | Nothing |

New with the judge: another provider receives the answers a model gave to our synthetic tasks,
including answers of local models. No user text is involved.

Keys are typed by their holder into `.env` (or the environment) and never into a chat, an issue or a
file under version control. A key that was pasted anywhere counts as exposed and is replaced
(`AGENTS.md`).

## 11. How to try it (before any pull request)

On a local stack only:

1. LLM config, **Try it yourself** on one model: judge five answers; check the automatic verdict
   appears only after each judgement.
2. The same in VS Code, Models, signed in with a personal token.
3. With the judge variables set, add a free model with no public ranking and wait: its levels should
   say "Quick automatic test", then be replaced by "Measured".
4. With `ADAPTAI_MY_SAVINGS=true`, follow the manual test in [metrics.md](metrics.md).
