'use strict';

// Rules for choosing questions and keeping score. No page code in this file.

const ROUND_SIZE = 5;
const STANDARD_MIX = { easy: 2, intermediate: 2, hard: 1 };
const LEVELS = ['easy', 'intermediate', 'hard'];

function shuffled(list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Take up to `size` questions, aiming for the mix. If a level runs short,
// fill the gap from the other levels, in `fillOrder`.
function pickMix(pool, mix, size, fillOrder) {
  const byLevel = {};
  LEVELS.forEach(l => { byLevel[l] = shuffled(pool.filter(q => q.difficulty === l)); });
  const picked = [];
  LEVELS.forEach(l => picked.push(...byLevel[l].splice(0, Math.max(0, mix[l] || 0))));
  fillOrder.forEach(l => picked.push(...byLevel[l].splice(0, size - picked.length)));
  return picked;
}

function easiestFirst(questions) {
  return LEVELS.flatMap(l => shuffled(questions.filter(q => q.difficulty === l)));
}

const unseenIn   = (pool, seen) => pool.filter(q => !seen.has(q.id));
const countHard  = questions => questions.filter(q => q.difficulty === 'hard').length;

// Five new questions, or null if the topic has fewer than five left.
function standardRound(pool, seen) {
  const unseen = unseenIn(pool, seen);
  if (unseen.length < ROUND_SIZE) return null;
  return easiestFirst(pickMix(unseen, STANDARD_MIX, ROUND_SIZE, ['intermediate', 'easy', 'hard']));
}

// Five new questions with more hard ones than last time, or null.
function harderRound(pool, seen, previousHard) {
  const unseen = unseenIn(pool, seen);
  const hardLeft = countHard(unseen);
  if (unseen.length < ROUND_SIZE || hardLeft <= previousHard) return null;
  const hard = Math.min(ROUND_SIZE, hardLeft, Math.max(3, previousHard + 1));
  const mix = { hard, intermediate: ROUND_SIZE - hard };
  return easiestFirst(pickMix(unseen, mix, ROUND_SIZE, ['easy', 'hard']));
}

// Only used after the player agrees to repeats: every unseen question is played
// first, then earlier ones, leaving out the round just played where possible.
function replayRound(pool, seen, lastIds) {
  const unseen = unseenIn(pool, seen).slice(0, ROUND_SIZE);
  const earlier = pool.filter(q => seen.has(q.id));
  const notLast = earlier.filter(q => !lastIds.includes(q.id));
  const picked = [...unseen];
  [notLast, earlier].forEach(group => {
    const need = ROUND_SIZE - picked.length;
    const available = group.filter(q => !picked.includes(q));
    const mix = {};
    LEVELS.forEach(l => {
      mix[l] = STANDARD_MIX[l] - picked.filter(q => q.difficulty === l).length;
    });
    picked.push(...pickMix(available, mix, need, ['intermediate', 'easy', 'hard']).slice(0, need));
  });
  const repeats = picked.slice(unseen.length);
  return [...easiestFirst(unseen), ...easiestFirst(repeats)];
}

// ── Playing a round ─────────────────────────────────────────────────────────

// type: 'Initial', 'Another', 'Another (with repeats)' or 'Harder'
// target: the score aimed for, kept with the round for the session export.
function newRound(questions, type, target) {
  return { questions, type, target, index: 0, revealed: false, results: [], issues: [], completedOn: null,
           startedAt: new Date().toISOString(), endedAt: null };
}

// The date where the player is, as YYYY-MM-DD. (toISOString would give UTC.)
function localDate(now) {
  const two = n => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

const currentQuestion = round => round.questions[round.index];
const currentResult   = round => round.results[round.index];
const isFinished      = round => round.index >= round.questions.length;

// Multiple choice: the first tap counts and cannot be changed.
function choose(round, letter) {
  const q = currentQuestion(round);
  if (!q || !q.options || !q.options[letter] || round.revealed) return false;
  round.revealed = true;
  round.results[round.index] = { outcome: letter === q.answer[0] ? 'correct' : 'missed', choice: letter, at: new Date().toISOString() };
  return true;
}

// Pass: earns nothing, shows the answer and cannot be changed.
function pass(round) {
  if (isFinished(round) || round.revealed) return false;
  round.revealed = true;
  round.results[round.index] = { outcome: 'passed', at: new Date().toISOString() };
  return true;
}

// Short answer: showing the answer does not score it.
function showAnswer(round) {
  const q = currentQuestion(round);
  if (!q || q.options || round.revealed) return false;
  round.revealed = true;
  return true;
}

// Short answer: "Got it" or "Missed it". Can be corrected until Next.
function judge(round, gotIt) {
  const q = currentQuestion(round);
  if (!q || q.options || !round.revealed) return false;
  const result = currentResult(round);
  if (result && result.outcome === 'passed') return false;
  const outcome = gotIt ? 'correct' : 'missed';
  if (result && result.outcome === outcome) return true;  // same verdict: keep its mark
  round.results[round.index] = { outcome, at: new Date().toISOString() };  // new verdict: any old mark is dropped
  return true;
}

// Optional marks: how an answer felt. They never change the score.
// Passes get no "Slip": nothing was answered, so nothing could slip.
const MARKS = {
  correct: ['Solid', 'Mostly sure', '50/50', 'Lucky guess'],
  missed:  ['Slip', 'Almost', 'Knew some', 'Greek to me'],
  passed:  ['Almost', 'Knew some', 'Greek to me'],
};

// Tap a mark to choose it, tap another to switch, tap it again to clear.
// Only for the current question, after it has a result.
function setMark(round, mark) {
  const result = isFinished(round) ? null : currentResult(round);
  if (!result || !MARKS[result.outcome].includes(mark)) return false;
  if (result.mark === mark) delete result.mark;
  else result.mark = mark;
  return true;
}

// Question issues: a problem with the question itself, not with the player's knowledge.
// Kept apart from outcome and mark, so a regrade keeps it and the score never changes.
const ISSUES = ['Answer key looks wrong', 'Question unclear', 'Typo or garbled text', 'Wrong topic or level', 'Other problem'];

// Tap a reason to report it, tap another to switch, tap it again to withdraw.
// Only for the current question, once its answer is showing.
function setIssue(round, reason) {
  if (isFinished(round) || !round.revealed || !ISSUES.includes(reason)) return false;
  if (!round.issues) round.issues = [];
  if (round.issues[round.index] === reason) delete round.issues[round.index];
  else round.issues[round.index] = reason;
  return true;
}

const issueAt     = (round, i) => (round.issues || [])[i];
const issueCount  = round => round.questions.filter((q, i) => issueAt(round, i)).length;

function next(round, now = new Date()) {
  if (isFinished(round) || !currentResult(round)) return false;
  round.index++;
  round.revealed = false;
  if (isFinished(round)) { round.completedOn = localDate(now); round.endedAt = now.toISOString(); }
  return true;
}

const score = round => round.results.filter(r => r.outcome === 'correct').length;

const OUTCOME_LABEL = { correct: 'Got it', missed: 'Missed', passed: 'Passed' };

// Plain text for pasting into a message or notes. It holds no personal details.
// `release` names the version of questions.json, so answers can be looked up later.
// `subject` (e.g. "MS Physics") names level and subject; without it the original Space format is kept.
function resultsText(topicName, round, target, release, subject) {
  const total = round.questions.length;
  const lines = round.questions.map((q, i) => {
    const { outcome, choice, mark } = round.results[i];
    const chose = outcome === 'missed' && choice ? ` (chose ${choice})` : '';
    const issue = issueAt(round, i);
    return `${i + 1}. ${q.id}: ${OUTCOME_LABEL[outcome]}${chose}${mark ? ` [${mark}]` : ''}${issue ? ` {Issue: ${issue}}` : ''}`;
  });
  const issues = issueCount(round);
  return [
    subject ? `NSB Drills: ${topicName}` : `Space Drills: ${topicName}`,
    ...(subject ? [`Subject: ${subject}`] : []),
    `Score ${score(round)}/${total}, target ${target}/${total}`,
    ...lines,
    ...(issues ? [`Question issues: ${issues} (in { }: a problem with the question, not a knowledge gap)`] : []),
    `Round: ${round.type || 'not recorded'}`,
    `Date: ${round.completedOn || 'not recorded'}`,
    `Bank: ${release || 'unlabeled'}`,
  ].join('\n');
}

// Every finished round since the page was loaded, oldest first.
// Each entry: { topicName, round, subject? }. Each round keeps its own target.
function sessionText(finished, release) {
  const points = finished.reduce((sum, f) => sum + score(f.round), 0);
  const total  = finished.reduce((sum, f) => sum + f.round.questions.length, 0);
  const count  = finished.length;
  const issues = finished.flatMap(f => f.round.questions
    .map((q, i) => ({ q, issue: issueAt(f.round, i) }))
    .filter(x => x.issue)
    .map(x => `- ${x.q.id} (${f.subject ? `${f.subject}: ` : ''}${f.topicName}): ${x.issue}`));
  return [
    finished.some(f => f.subject) ? 'NSB Drills session' : 'Space Drills session',
    `Rounds: ${count}, score ${points}/${total}`,
    `Bank: ${release || 'unlabeled'}`,
    'Marks in [ ] are optional. No mark means none was chosen.',
    ...finished.map((f, i) =>
      `\n--- Round ${i + 1} of ${count} ---\n${resultsText(f.topicName, f.round, f.round.target, release, f.subject)}`),
    ...(issues.length ? [`\nQuestion issues (${issues.length}). Scores are unchanged; leave these out of knowledge gaps:`, ...issues] : []),
  ].join('\n');
}

// ── Session record: JSON download and coaching report ───────────────────────
// One record of the session. "Download (JSON)" saves it as is; "Copy for coaching" writes the same record as text.
// Self-contained: every question is included with its full text, options and official answer.
// No names or personal details. Nothing is sent anywhere: the player copies or downloads it.
// The format is documented in session-format.md. Change SCHEMA_VERSION when a field changes meaning.

const SCHEMA = 'nsb-practice-session';
const SCHEMA_VERSION = 1;
const LEVEL_LABEL = { HS: 'High school', MS: 'Middle school' };
const OUTCOME_CODE = { correct: 'correct', missed: 'incorrect', passed: 'passed' };
const OUTCOME_TEXT = { correct: 'Got it', incorrect: 'Missed', passed: 'Passed', skipped: 'Skipped' };
const CHECK_TEXT = {
  ai_pdf_checked: 'official question, AI-checked against the original paper, not checked by a person',
  auto_screened:  'official question, screened by computer, not checked by a person',
  space_original: 'official question from the original Space drill set',
};

// Where an official question came from, read from its ID: "2016-MS-Rd16-BN-8", "2019-Set13-HS-Rd4-BN-11".
// Some IDs carry an archive number instead of the round printed on the paper. `round` keeps the number in the ID;
// `round_name` is the round as printed.
const ROUND_NAMES = {
  '2019-MS-102': 'Round Robin 2', '2019-MS-105': 'Round Robin 5',
  '2019-MS-151': 'Double Elimination 1', '2019-MS-153': 'Double Elimination 3',
};

function sourceFromId(id) {
  const m = /^(\d{4})-(?:(Set\d+)-)?(HS|MS)-Rd(\w+)-(TU|BN)-(\d+)$/.exec(id);
  if (!m) return null;
  return { year: Number(m[1]), set: m[2] || null, level: m[3], round: m[4],
           round_name: ROUND_NAMES[`${m[1]}-${m[3]}-${m[4]}`] || `Round ${m[4]}`,
           role: m[5] === 'TU' ? 'Toss-up' : 'Bonus', number: Number(m[6]) };
}

const sourceText = s => s
  ? `NSB ${s.year} ${LEVEL_LABEL[s.level]}${s.set ? ` ${s.set}` : ''}, ${s.round_name}, ${s.role} ${s.number}`
  : 'not recorded';

// A short fingerprint of the question's wording, options and answer (FNV-1a, 32 bits, over the UTF-16 code units
// of JSON.stringify([question, options, answer])). Lets an importer notice if a question's text ever changes.
function contentHash(q) {
  const text = JSON.stringify([q.question, q.options || null, q.answer]);
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return `fnv1a32:${h.toString(16).padStart(8, '0')}`;
}

// A random session ID, e.g. "S20261221-4f9a0c1d". `randomHex` gives eight hex digits.
const sessionIdFor = (now, randomHex) => `S${localDate(now).replace(/-/g, '')}-${randomHex}`;

// session: { id, startedAt, exportSeq }
// entries: every round in the order played, finished or left early:
//   { topicName, topicId, subject, level, subjectName, mode, topicNames, round, left, leftAt }
function sessionRecord(entries, release, session, now = new Date()) {
  const earlier = new Map();   // question ID -> attempt IDs so far in this session
  const rounds = entries.map((e, r) => {
    const roundId = `${session.id}-R${r + 1}`;
    const reached = e.left ? Math.min(e.round.index + 1, e.round.questions.length) : e.round.questions.length;
    const attempts = e.round.questions.slice(0, reached).map((q, i) => {
      const result = e.round.results[i];
      const source = sourceFromId(q.id);
      const attemptId = `${roundId}-Q${i + 1}`;
      const before = earlier.get(q.id) || [];
      earlier.set(q.id, [...before, attemptId]);
      const outcome = result ? OUTCOME_CODE[result.outcome] : 'skipped';
      return {
        attempt_id: attemptId,
        position: i + 1,
        question: {
          id: q.id,
          content_hash: contentHash(q),
          provenance: q.provenance || 'official',
          check: q.check || 'space_original',
          level: (source && source.level) || e.level,
          subject: e.subject,
          topics: q.topics ? q.topics.map(t => ({ id: t, name: (e.topicNames || {})[t] || t }))
                           : [{ id: e.topicId || null, name: e.topicName }],
          difficulty: q.difficulty || null,
          difficulty_basis: q.difficulty ? (q.check ? 'estimated' : 'curated') : null,
          source,
          text: q.question,
          options: q.options || null,
          answer: q.answer,
        },
        outcome,
        response: result && result.choice ? { kind: 'choice', choice: result.choice, text: q.options[result.choice] }
          : result && result.outcome !== 'passed' ? { kind: 'self_assessed' }
          : { kind: 'none' },
        classification: (result && result.mark) || null,
        issue: issueAt(e.round, i) || null,
        answered_at: (result && result.at) || null,
        earlier_attempts_this_session: before,
      };
    });
    const correct = attempts.filter(a => a.outcome === 'correct').length;
    return {
      round_id: roundId,
      sequence: r + 1,
      mode: e.mode || 'topic_drill',
      status: e.left ? 'left_early' : 'finished',
      subject: e.subject,
      topic: { id: e.topicId || null, name: e.topicName },
      round_type: e.round.type || null,
      target: e.round.target,
      size: e.round.questions.length,
      started_at: e.round.startedAt || null,
      ended_at: e.left ? (e.leftAt || null) : (e.round.endedAt || null),
      // The day the round finished, or the player left, or (if neither was recorded) started. Never the export day.
      local_date: e.round.completedOn || e.leftOn ||
        (e.round.startedAt ? localDate(new Date(e.round.startedAt)) : localDate(now)),
      score: { correct, attempted: attempts.length },
      attempts,
    };
  });
  const done = rounds.filter(r => r.status === 'finished');
  return {
    schema: SCHEMA,
    schema_version: SCHEMA_VERSION,
    format_doc: 'session-format.md',
    app: 'NSB Drills (Preview)',
    catalog_release: release || 'unlabeled',
    session_id: session.id,
    session_started_at: session.startedAt || null,
    exported_at: now.toISOString(),
    export_seq: session.exportSeq || 1,
    summary: {
      rounds_finished: done.length,
      rounds_left_early: rounds.length - done.length,
      correct_in_finished_rounds: done.reduce((n, r) => n + r.score.correct, 0),
      questions_in_finished_rounds: done.reduce((n, r) => n + r.score.attempted, 0),
      question_issues: rounds.reduce((n, r) => n + r.attempts.filter(a => a.issue).length, 0),
    },
    rounds,
  };
}

function coachingText(record) {
  const s = record.summary;
  const out = [
    'NSB practice report (self-contained: every question is written out in full)',
    `Session ${record.session_id} · exported ${record.exported_at.slice(0, 10)} · question catalog ${record.catalog_release}`,
    `Rounds finished: ${s.rounds_finished}, score ${s.correct_in_finished_rounds}/${s.questions_in_finished_rounds}` +
      (s.rounds_left_early ? ` · rounds left early: ${s.rounds_left_early}` : '') +
      ` · question issues reported: ${s.question_issues}`,
    'No names or personal details are included.',
    '',
    'How to read this report',
    '- Result: Got it, Missed or Passed (Passed = no answer given). Skipped = on screen when the player left the round, not answered.',
    '- Short answers are self-assessed: the player answered aloud and judged it against the official answer. Their words were not recorded.',
    '- Multiple choice: the option the player tapped is recorded.',
    '- Confidence is the player\'s own optional rating. None = not chosen.',
    '- Question issue = the player reported a problem with the question itself. Treat it as a possible question error, not a knowledge gap.',
    '- Questions screened by computer were not checked by a person and may occasionally contain errors. Difficulty marked "estimated" is approximate.',
    '- "Seen earlier" marks a question that came up again in this session.',
  ];
  record.rounds.forEach(r => {
    out.push('', '='.repeat(60),
      `Round ${r.sequence} of ${record.rounds.length} · ${r.mode === 'topic_drill' ? 'Topic drill' : r.mode} · ${r.status === 'finished' ? 'finished' : 'left early'}`,
      `Round ID ${r.round_id} · ${r.subject} · Topic: ${r.topic.name}${r.round_type ? ` · ${r.round_type} round` : ''}`,
      `Date ${r.local_date} · Score ${r.score.correct}/${r.score.attempted}` +
        (r.status === 'finished' ? ` (target ${r.target}/${r.size})` : ` (left after ${r.score.attempted} of ${r.size} questions)`),
      '='.repeat(60));
    r.attempts.forEach(a => {
      const q = a.question;
      out.push('',
        `Question ${a.position} of ${r.size} · Attempt ${a.attempt_id} · ID ${q.id}` +
          (a.earlier_attempts_this_session.length ? ` · Seen earlier: ${a.earlier_attempts_this_session.join(', ')}` : ''),
        `Subject: ${q.subject} (${LEVEL_LABEL[q.level] || q.level}) · Topic${q.topics.length > 1 ? 's' : ''}: ${q.topics.map(t => t.name).join('; ')}` +
          (q.difficulty ? ` · Difficulty: ${q.difficulty}${q.difficulty_basis === 'estimated' ? ' (estimated)' : ''}` : ''),
        `Source: ${sourceText(q.source)} · ${CHECK_TEXT[q.check] || q.check}`,
        `Question: ${q.text}`,
        ...(q.options ? Object.entries(q.options).map(([l, t]) => `  ${l}) ${t}`) : []),
        `Official answer: ${q.answer}`,
        `Player's answer: ${a.response.kind === 'choice' ? `${a.response.choice}) ${a.response.text}`
          : a.response.kind === 'self_assessed' ? 'not recorded (short answer, self-assessed)'
          : a.outcome === 'passed' ? 'none (passed)' : 'none (skipped)'}`,
        `Result: ${OUTCOME_TEXT[a.outcome]} · Confidence: ${a.classification || 'none'}`,
        ...(a.issue ? [`Question issue: ${a.issue}`] : []));
    });
  });
  return out.join('\n');
}
