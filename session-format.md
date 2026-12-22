# NSB practice session format (`nsb-practice-session`, version 1)

"Download (JSON)" in NSB Practice saves one practice session as a single JSON file. "Copy for coaching" writes the same
data as readable text. Each file holds everything needed to understand it, including every question's full text,
options and official answer. It contains no names or personal details. The app never sends it anywhere: the player
chooses to save or copy it.

## Importing without double counting

- **Session**: `session_id` is random and stays the same for every export of that session. A session ends when the
  player taps New session or reloads the page.
- **Re-exports**: the same session can be exported more than once while it grows. `export_seq` counts up with each
  copy or download. Keep only the export with the highest `export_seq` for a `session_id`, and replace earlier ones
  instead of adding them.
- **Attempts**: `attempt_id` is unique and stable across re-exports. It is the key for an attempt. In a topic drill it
  is `<session>-R<n>-Q<position>`, where `R<n>` is given when the round starts (the n-th topic drill started in the
  session) and never changes. In a historical round it is `<play>-TU<n>` or `<play>-BN<n>` (see below).
  Fields of an attempt may be filled in later, such as a confidence mark chosen in the review after a historical round.
  **Count each `attempt_id` once.** If it appears more than once (in re-exports, or in a split-off copy and its
  original), combine its versions field by field, because the confidence mark and the question issue are edited
  independently:
  - `outcome`, `response` and `answered_at` from the version with the latest `answered_at`;
  - `classification` and `classified_during` from the version with the latest `classification_updated_at`;
  - `issue` from the version with the latest `issue_updated_at` (`null` means never touched and loses to any change).

  A cleared mark or a withdrawn issue is a change with its own time, so a later clear wins over an earlier value.
- **Historical rounds**: a historical round is saved in the browser and can be resumed after a reload, so the same
  play can appear in exports of more than one session. Its `round_id` is the play ID (`H<YYYYMMDD>-<8 hex>`), which
  stays the same for that play. `save_seq` counts up with every change to the play. Across all imported files, keep
  only the copy of each historical `round_id` with the highest `save_seq` for round-level fields (status, scores), and
  replace earlier copies. Attempts follow the attempt rule above. Topic-drill rounds are never resumed, so the session
  rule above covers them.
- **Split-off copies**: a play is only ever saved over the exact revision it last stored. If a save fails, or another
  tab or window changed the saved play, a copy that had been stored before stops saving and becomes its own play: a
  new `round_id`, with `forked_from: { play_id, save_seq }` naming the play and revision it split from. Its `save_seq`
  never competes with the original's.
  - Answers it shares with the original (`inherited: true`) keep the original's `attempt_id`, so the attempt rule
    counts each of them once, whether or not the original is in the same import. A mark or an issue changed in
    either copy wins if it is newer, each on its own time.
  - For counting rounds, a split-off copy and its original are one play: group by `forked_from.play_id`, or by
    `round_id` when `forked_from` is `null`. The play is finished if any copy is, else in progress if any is, else left
    early.
  - The app's own totals (`summary`, the on-screen session line and the coaching report) follow exactly these rules.
    The coaching report shows each attempt's combined confidence and issue in every copy, noting when the latest
    change was made in the other copy.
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
| `summary` | Totals: `rounds_finished`, `rounds_left_early`, `rounds_in_progress` (historical rounds saved but not finished), `correct_in_finished_rounds`, `questions_in_finished_rounds`, `question_issues`. Each play and each attempt is counted once, by the import rules above |
| `rounds` | Every round in the order played: finished, left early, or (historical rounds only) in progress. A historical round with nothing answered is not listed while it can still be resumed; once restarted or cleared it is listed, with the question that was on screen as `skipped` |

## Round

| Field | Meaning |
|---|---|
| `round_id` | Topic drill: `<session>-R<n>`, given when the round starts; it does not depend on which other rounds an export lists. Historical round: the play ID (see above) |
| `sequence` | 1, 2, 3, …: position in this export only. Not an identifier; use `round_id` |
| `mode` | `topic_drill` or `historical_round` |
| `status` | `finished` or `left_early`; historical rounds also `in_progress` (saved, can be resumed). A historical round is `left_early` when the player restarted or cleared it. Scores of rounds left early do not count in the app's session score |
| `subject` | Level and subject, e.g. `MS Physics`. `null` for a historical round (each question has its own subject) |
| `topic` | `{ id, name }`. A mixed round has an id ending in `-mixed`. `null` for a historical round |
| `round_type` | `Initial`, `Another`, `Another (with repeats)` or `Harder`; `Historical` for a historical round |
| `target` | The score the player aimed for. `null` for a historical round |
| `size` | Questions in the round. For a historical round, the playable questions (left-out slots not included) |
| `started_at`, `ended_at` | ISO 8601 (UTC). `ended_at` is when the last question finished or the player left; `null` while in progress |
| `local_date` | The player's local date, YYYY-MM-DD: the day the round finished or the player left it (a historical round in progress: the day it was started). It does not change when the session is exported again later |
| `score` | `{ correct, attempted }`. `attempted` counts questions shown, including passes and the skipped one |
| `attempts` | One per question shown, in order. Questions never shown in a round left early are not listed |

### Historical round only

A historical round is a whole official round in its original order: toss-up 1, bonus 1, toss-up 2 and so on. Every
bonus is played whatever happened on its toss-up. Slots with a problem found in screening are left out: they keep their
place, are announced during play and are never counted. Confidence marks are chosen in the review after the round.

| Field | Meaning |
|---|---|
| `play_id` | Same as `round_id` |
| `forked_from` | `null`, or `{ play_id, save_seq }` for a split-off copy (see "Split-off copies" above) |
| `save_seq` | Counts up with every change to this play, including a restart or clear that ends it; see "Historical rounds" above. Two exports of one play with the same `save_seq` hold the same data |
| `content_release` | Version label of the rounds file, e.g. `nsb-rounds-2026-12-21` |
| `source` | `{ round, title, year, level, round_label }`, e.g. `2015-MS-Rd15`, `2015 Middle School Round 15A`, 2015, `MS`, `15A` (the label printed on the paper) |
| `printed` | `{ tossups, bonuses }`: how many the original round had |
| `scores` | `{ tossup, bonus, overall }`, each `{ correct, attempted }`, counting answered questions only (not skipped, not left out) |
| `left_out`, `not_reached` | How many slots were left out in screening, and how many playable slots the player has not reached |
| `slots` | Every slot of the original round in order: `{ number, role, id, status }` plus `attempt_id` when played. `role` is `tossup` or `bonus`. `status` is `answered`, `skipped` (on screen when the round was restarted or cleared), `not_reached` or `left_out` (with `reason`) |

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
| `classification_updated_at` | ISO 8601 (UTC) of the last change to `classification`: when it was last set or cleared, or the verdict time if it was never touched (a new verdict starts with no mark). `null` if skipped |
| `issue_updated_at` | ISO 8601 (UTC) of the last change to `issue`: when it was last reported, switched or withdrawn. `null` if never touched |
| `classified_during` | `play` (topic drill), `review` (historical round, chosen after the round), or `null` when there is no mark |
| `earlier_attempts_this_session` | `attempt_id`s of earlier attempts at the same question in this session |
| `inherited` | Historical round only: `true` for an answer a split-off copy shares with the play it split from. It carries the original's `attempt_id`, so it is counted once; otherwise `false` |
| `role`, `number` | Historical round only: `tossup` or `bonus`, and the original question number |
| `tossup_left_out` | Historical round only: for a bonus, `true` if its toss-up was left out (the bonus stands on its own); `null` for a toss-up |

## Question

| Field | Meaning |
|---|---|
| `id` | Official question ID, e.g. `2016-MS-Rd16-BN-8` |
| `content_hash` | See above |
| `provenance` | `official` (from a National Science Bowl question set). Future values: `ai_variant`, `ai_new`, always labelled as such |
| `check` | How the question was checked: `space_original` (the original Space drill set), `ai_pdf_checked` (compared with the original paper by AI, not by a person), `auto_screened` (screened by computer, not checked by a person), `ai_text_reviewed` (historical rounds: screened by computer and an AI read of the text, not checked by a person). None of these means "verified by a person" |
| `level` | `HS` or `MS` |
| `subject` | e.g. `MS Physics` |
| `topics` | `[{ id, name }]`, one or two. Two means the question fits both. Empty for a historical round |
| `difficulty` | `easy`, `intermediate` or `hard`, or `null` (always `null` in a historical round) |
| `difficulty_basis` | `curated` (Space set) or `estimated` (from question type; approximate) |
| `source` | `{ year, set, level, round, round_name, role, number }`, read from the ID. `round` is the round as written in the ID. `round_name` is the round as printed on the paper: usually `Round <round>`, but some IDs carry an archive number instead, e.g. 2019 MS `151` is `Double Elimination 1` and `102` is `Round Robin 2`. `role` is `Toss-up` or `Bonus` |
| `text`, `options`, `answer` | As shown to the player. `options` is `{ "W": …, "X": …, "Y": …, "Z": … }` or `null`. `answer` is the official answer, including any accepted alternatives |
