# Usability sessions (KR1.3)

One JSON file per session with a non-developer, committed after the session. OKR Pulse counts
the files here: a session counts for KR1.3 when the participant is not a developer and got a
first explained recommendation **unaided** and **with no setup step**.

Name the file `<YYYY-MM-DD>-<participant code>.json`, for example `2026-12-05-P1.json`. Use a
code (P1, P2…), never a name: the real names stay in the team's Drive. Write down what
happened, not what should have happened; a session that did not succeed is still recorded
(with `unaided: false`), it just does not count.

```json
{
  "date": "2026-12-05",
  "participant": { "code": "P1", "developer": false, "role": "teacher" },
  "observer": "Ricardo Rodrigues",
  "build": "develop @ <commit>",
  "result": {
    "first_explained_recommendation": true,
    "unaided": true,
    "setup_steps": 0,
    "minutes_to_first_recommendation": 4
  },
  "notes": "Link to the notes in Drive (card AA-015)."
}
```
