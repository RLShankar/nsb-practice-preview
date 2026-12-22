# NSB practice session format (`nsb-practice-session`, version 1)

"Download (JSON)" in NSB Drills saves one practice session as a single JSON file. "Copy for coaching" writes the same
data as readable text. Each file holds everything needed to understand it, including every question's full text,
options and official answer. It contains no names or personal details. The app never sends it anywhere: the player
chooses to save or copy it.

## Importing without double counting

- **Session**: `session_id` is random and stays the same for every export of that session. A session ends when the
  player taps New session or reloads the page.
- **Re-exports**: the same session can be exported more than once while it grows. `export_seq` counts up with each
  copy or download. Keep only the export with the highest `export_seq` for a `session_id`, and replace earlier ones
  instead of adding them.
- **Attempts**: `attempt_id` (`<session>-R<round>-Q<position>`) is unique and stable across re-exports. It is the key
  for an attempt. Fields of an attempt may be filled in later. In version 1 that happens only within the export that
  replaces it.
- **Repeats**: if a question comes up again within a session, it is a new attempt with a new `attempt_id` and the
  same `question.id`. `earlier_attempts_this_session` lists the earlier ones. Across sessions, match on `question.id`.
- **Question identity**: `question.id` identifies the official question (year, set, level, round, toss-up or bonus,
  number). `question.content_hash` is a fingerprint of the text, options and answer as shown. It is FNV-1a 32-bit
  over the UTF-16 code units of `JSON.stringify([text, options, answer])`. If it differs between two attempts with the
  same ID, the wording or answer changed between catalog releases.

## Top level

| Field | Meaning |
|---|---|
| `schema` | Always `"nsb-practice-session"` |
| `schema_version` | `1`. A new version number means a field changed meaning; new optional fields may appear without one |
| `format_doc` | This document |
| `app` | The app that wrote the file |
| `catalog_release` | Version label of the question catalog, e.g. `nsb-drills-2026-12-21` |
| `session_id` | e.g. `S20261221-4f9a0c1d` (date the session started, then random hex) |
| `session_started_at`, `exported_at` | ISO 8601 timestamps (UTC) |
| `export_seq` | 1, 2, 3, … for successive exports of this session |
| `summary` | Totals: `rounds_finished`, `rounds_left_early`, `correct_in_finished_rounds`, `questions_in_finished_rounds`, `question_issues` |
| `rounds` | Every round in the order played, finished or left early |

## Round

| Field | Meaning |
|---|---|
| `round_id` | `<session>-R<n>` |
| `sequence` | 1, 2, 3, … |
| `mode` | `topic_drill` (version 1). Historical rounds will add `historical_round` with extra round fields |
| `status` | `finished` or `left_early`. Scores of rounds left early do not count in the app's session score |
| `subject` | Level and subject, e.g. `MS Physics` |
| `topic` | `{ id, name }`. A mixed round has an id ending in `-mixed` |
| `round_type` | `Initial`, `Another`, `Another (with repeats)` or `Harder` |
| `target` | The score the player aimed for |
| `size` | Questions in the round |
| `started_at`, `ended_at` | ISO 8601 (UTC). `ended_at` is when the last question finished or the player left |
| `local_date` | The player's local date, YYYY-MM-DD: the day the round finished or the player left it. It does not change when the session is exported again later |
| `score` | `{ correct, attempted }`. `attempted` counts questions shown, including passes and the skipped one |
| `attempts` | One per question shown, in order. Questions never shown in a round left early are not listed |

## Attempt

| Field | Meaning |
|---|---|
| `attempt_id`, `position` | See above. `position` is 1-based within the round |
| `question` | The full question (below) |
| `outcome` | `correct`, `incorrect`, `passed` (shown, player chose Pass) or `skipped` (on screen when the player left the round; not answered) |
| `response` | `{ "kind": "choice", "choice": "X", "text": "…" }` for multiple choice; `{ "kind": "self_assessed" }` for a short answer judged by the player (their words are not recorded); `{ "kind": "none" }` for passed or skipped |
| `classification` | The player's optional confidence mark, or `null` if none was chosen. Correct: `Solid`, `Mostly sure`, `50/50`, `Lucky guess`. Incorrect: `Slip`, `Almost`, `Knew some`, `Greek to me`. Passed: `Almost`, `Knew some`, `Greek to me` |
| `issue` | `null`, or a problem the player reported with the question itself: `Answer key looks wrong`, `Question unclear`, `Typo or garbled text`, `Wrong topic or level`, `Other problem`. It does not change the outcome or score. Analysis should treat it as a possible question error, not a knowledge gap, until resolved |
| `answered_at` | ISO 8601 (UTC) of the latest verdict, or `null` if skipped |
| `earlier_attempts_this_session` | `attempt_id`s of earlier attempts at the same question in this session |

## Question

| Field | Meaning |
|---|---|
| `id` | Official question ID, e.g. `2016-MS-Rd16-BN-8` |
| `content_hash` | See above |
| `provenance` | `official` (from a National Science Bowl question set). Future values: `ai_variant`, `ai_new`, always labelled as such |
| `check` | How the question was checked: `space_original` (the original Space drill set), `ai_pdf_checked` (compared with the original paper by AI, not by a person), `auto_screened` (screened by computer, not checked by a person). None of these means "verified by a person" |
| `level` | `HS` or `MS` |
| `subject` | e.g. `MS Physics` |
| `topics` | `[{ id, name }]`, one or two. Two means the question fits both |
| `difficulty` | `easy`, `intermediate` or `hard`, or `null` |
| `difficulty_basis` | `curated` (Space set) or `estimated` (from question type; approximate) |
| `source` | `{ year, set, level, round, round_name, role, number }`, read from the ID. `round` is the round as written in the ID. `round_name` is the round as printed on the paper: usually `Round <round>`, but some IDs carry an archive number instead, e.g. 2019 MS `151` is `Double Elimination 1` and `102` is `Round Robin 2`. `role` is `Toss-up` or `Bonus` |
| `text`, `options`, `answer` | As shown to the player. `options` is `{ "W": …, "X": …, "Y": …, "Z": … }` or `null`. `answer` is the official answer, including any accepted alternatives |
