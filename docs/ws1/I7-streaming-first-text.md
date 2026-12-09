# I7 · Streaming das respostas do chat: time to the first text

Card: [I7 · Streaming das respostas do chat](https://app.clickup.com/t/1an3cktdygm).

## What already existed

The chat answer already streams. `backend/app/chat.py` reads the provider with
`astream` and sends each piece as a Server-Sent Event (`delta`); the web chat
(`frontend/src/api.ts`, `streamChat`) and the IDE (`vscode-extension/src/chat.ts`)
show each piece as it arrives. This was delivered by E2 (SSE, Stop and Retry).
What was missing was a measurement of how long the user waits for the first text.

## What this change adds

Migration `019_llm_first_output.sql` adds one nullable column to the I2 ledger:

| Column | Meaning |
|---|---|
| `first_output_ms` | Milliseconds from provider admission (the moment the I2 queue lets the call start) to the first streamed chunk with visible answer text |

- Only `content` text counts. Reasoning-only chunks (empty `content`) do not: the
  production model `openai/gpt-oss-20b` reasons before it answers, and that silent time
  is exactly what the user experiences as waiting. It is therefore included.
- It is NULL when no visible text arrived: non-stream calls, failures before text,
  Stop before text and empty answers. NULL is never replaced by an estimate.
- Stop after the first text keeps the measured value.
- What the user waits in total before the first text = `wait_ms` (queue) +
  `first_output_ms`. Network time between the backend and the browser is not in the
  ledger; I8's production runner measures it from the client side.

No prompt, model, rubric, catalogue or generation parameter changes. The value is
anonymous operational metadata in the existing RLS-protected ledger, like the other I2
fields. No user, prompt or answer text is stored.

`scripts/export_llm_usage.py` now exports `first_output_ms`; the export format is
`llm-calls-2` (it adds one field to `llm-calls-1`).

## Reading the measurement

Operator query (database owner, never a public endpoint):

```sql
SELECT model,
       count(*) FILTER (WHERE first_output_ms IS NOT NULL) AS measured,
       count(*) FILTER (WHERE first_output_ms IS NULL) AS no_text,
       percentile_disc(0.5) WITHIN GROUP (ORDER BY first_output_ms) AS p50_first_text_ms,
       percentile_disc(0.95) WITHIN GROUP (ORDER BY first_output_ms) AS p95_first_text_ms,
       percentile_disc(0.5) WITHIN GROUP (ORDER BY wait_ms + first_output_ms)
         AS p50_with_queue_ms
FROM llm_calls
WHERE operation = 'stream' AND status IN ('succeeded', 'cancelled')
GROUP BY model;
```

Report `no_text` beside the percentiles. Rows recorded before migration 019 have NULL
and must not be counted as "no text".

## Cases and tests

All in `backend/tests/test_first_output.py` (real local PostgreSQL, synthetic models):

| Case | Test |
|---|---|
| Only answer text counts (string, text parts, reasoning parts, empty) | `test_visible_text_counts_only_answer_text` |
| Reasoning chunks before the answer are included; later text is not | `test_first_visible_text_is_recorded_after_reasoning_chunks` |
| Stream with no visible text stays NULL | `test_stream_with_no_visible_text_keeps_first_output_unknown` |
| Stop before any text stays NULL | `test_stop_before_any_text_keeps_first_output_unknown` |
| Stop after text keeps the value | `test_stop_after_text_keeps_the_measured_first_output` |
| Non-stream completion stays NULL | `test_non_stream_completion_has_no_first_output` |
| Failure before text stays NULL | `test_failed_stream_before_text_has_no_first_output` |
| Real chat path (`answer_events`) records it | `test_chat_answer_records_first_output_for_the_streamed_reply` |
| Export includes it, no content | `test_export_includes_first_output_and_no_content` |
| Final write overwrites the running row | `test_first_output_update_overwrites_the_running_row` |
| Negative values refused by the database | `test_negative_first_output_is_refused_by_the_database` |

## Manual test (G2)

With the disposable local PostgreSQL (`docker compose up -d postgres`) and the backend
running locally with a Groq **evaluation** key (never the production key):

1. Open the chat, send a question, watch the answer appear piece by piece.
2. Press Stop on a second question before any text appears, and on a third after some
   text appears.
3. Run `uv run python scripts/export_llm_usage.py --output reports/i7-usage.json` and
   check: the first answer has a `first_output_ms` below its `duration_ms`; the Stop
   before text has `null`; the Stop after text has a value.

Record the build, model, the three values and what you saw on screen.

## Limits

- Per process, like I2. The value starts at admission, not at the HTTP request: time
  spent before the model call (authentication, history load) is measured by I8 from
  the client.
- Production values are only collected after this migration reaches production
  (promotion to `main`).

Rollback: revert the application code; the nullable column can stay (forward-compatible).
Do not drop the column or delete rows to roll back.
