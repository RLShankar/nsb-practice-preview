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
  return !isFinished(round) && setMarkAt(round, round.index, mark);
}

// The same for any answered question: historical rounds are marked in the review after the round.
function setMarkAt(round, i, mark) {
  const result = round.results[i];
  if (!result || !MARKS[result.outcome].includes(mark)) return false;
  if (result.mark === mark) delete result.mark;
  else result.mark = mark;
  result.markedAt = new Date().toISOString();   // when the mark last changed, cleared included
  return true;
}

// Question issues: a problem with the question itself, not with the player's knowledge.
// Kept apart from outcome and mark, so a regrade keeps it and the score never changes.
const ISSUES = ['Answer key looks wrong', 'Question unclear', 'Typo or garbled text', 'Wrong topic or level', 'Other problem'];

// Tap a reason to report it, tap another to switch, tap it again to withdraw.
// Only for the current question, once its answer is showing.
function setIssue(round, reason) {
  return !isFinished(round) && round.revealed && setIssueAt(round, round.index, reason);
}

// The same for any question whose answer has been shown (the review after a historical round).
function setIssueAt(round, i, reason) {
  const shown = round.results[i] || (i === round.index && round.revealed);
  if (!shown || !ISSUES.includes(reason)) return false;
  if (!round.issues) round.issues = [];
  if (round.issues[i] === reason) round.issues[i] = null;
  else round.issues[i] = reason;
  if (!round.issueTimes) round.issueTimes = [];
  round.issueTimes[i] = new Date().toISOString();   // when the issue last changed, withdrawn included
  return true;
}

// The confidence mark and the issue are edited independently, so each has its own time of last change.
// A mark's time is when it was last set or cleared; a new verdict drops any mark, so the verdict time counts too.
// An issue's time is when it was last reported, switched or withdrawn, or null if it was never touched.
function classificationTime(round, i) {
  const result = round.results[i];
  if (!result) return null;
  return result.markedAt && result.markedAt > result.at ? result.markedAt : result.at;
}
const issueTime = (round, i) => (round.issueTimes || [])[i] || null;

// Combine the versions of one attempt (the same attempt_id in several copies or exports), field by field:
// the result from the latest answered_at, the confidence mark from the latest classification_updated_at, the issue
// from the latest issue_updated_at (an issue never touched loses to any change). Returns the effective attempt, with
// from_classification and from_issue naming the round_id each value came from.
function mergeAttempt(versions) {
  const latest = key => versions.reduce((best, v) => ((v[key] || '') > (best[key] || '') ? v : best));
  const result = latest('answered_at'), mark = latest('classification_updated_at'), issue = latest('issue_updated_at');
  return {
    ...result,
    classification: mark.classification, classified_during: mark.classified_during,
    classification_updated_at: mark.classification_updated_at,
    issue: issue.issue, issue_updated_at: issue.issue_updated_at,
    from_classification: mark.round_id, from_issue: issue.round_id,
  };
}

// Every attempt of the given rounds, combined by attempt_id: attempt_id -> effective attempt.
function effectiveAttempts(rounds) {
  const versions = new Map();
  rounds.forEach(r => r.attempts.forEach(a => {
    versions.set(a.attempt_id, [...(versions.get(a.attempt_id) || []), { ...a, round_id: r.round_id }]);
  }));
  return new Map([...versions].map(([id, list]) => [id, mergeAttempt(list)]));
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
// Each entry: { topicName, round, subject? } or, for a historical round, { topicName, round, hist: { manifest, release } }.
function sessionText(finished, release) {
  const points = finished.reduce((sum, f) => sum + score(f.round), 0);
  const total  = finished.reduce((sum, f) => sum + f.round.questions.length, 0);
  const count  = finished.length;
  const issues = finished.flatMap(f => f.round.questions
    .map((q, i) => ({ q, issue: issueAt(f.round, i) }))
    .filter(x => x.issue)
    .map(x => `- ${x.q.id} (${f.subject ? `${f.subject}: ` : ''}${f.topicName}): ${x.issue}`));
  return [
    finished.some(f => f.subject || f.hist) ? 'NSB Drills session' : 'Space Drills session',
    `Rounds: ${count}, score ${points}/${total}`,
    `Bank: ${release || 'unlabeled'}`,
    'Marks in [ ] are optional. No mark means none was chosen.',
    ...finished.map((f, i) =>
      `\n--- Round ${i + 1} of ${count} ---\n${f.hist ? historicalText(f.hist.manifest, f.round, f.hist.release, 'finished')
        : resultsText(f.topicName, f.round, f.round.target, release, f.subject)}`),
    ...(issues.length ? [`\nQuestion issues (${issues.length}). Scores are unchanged; leave these out of knowledge gaps:`, ...issues] : []),
  ].join('\n');
}

// ── Historical rounds ───────────────────────────────────────────────────────
// A whole official round in its original order: toss-up 1, bonus 1, toss-up 2 and so on. Untimed.
// Every bonus is played whatever happened on its toss-up. A slot left out in screening keeps its place,
// is announced, and is never counted. Marks are chosen in the review after the round, not during play.

const ROLE_NAME = { TU: 'Toss-up', BN: 'Bonus' };
const LEVEL_NAME_OF = { HS: 'High School', MS: 'Middle School' };
const roundTitle = m => `${m.year} ${LEVEL_NAME_OF[m.level] || m.level} Round ${m.round}`;
const slotName = s => `${ROLE_NAME[s.role]} ${s.number}`;

// The playable questions in order. Each carries the slots left out just before it, so play can announce them.
function historicalQuestions(manifest) {
  const questions = [];
  let gaps = [];
  manifest.slots.forEach(slot => {
    if (slot.omitted) { gaps.push({ role: slot.role, number: slot.number, id: slot.id }); return; }
    questions.push({ id: slot.id, question: slot.question, options: slot.options, answer: slot.answer,
                     provenance: slot.provenance, check: slot.check, subject: slot.subject,
                     role: slot.role, number: slot.number, tossupOmitted: !!slot.tossup_omitted, gapsBefore: gaps });
    gaps = [];
  });
  return { questions, gapsAfter: gaps };
}

function newHistoricalRound(manifest, playId, now = new Date()) {
  const round = newRound(historicalQuestions(manifest).questions, 'Historical', null);
  return Object.assign(round, { roundId: manifest.id, playId, saveSeq: 0, startedAt: now.toISOString(),
                                persistedSeq: 0, persistedAnswered: 0, forkedFrom: null, inherited: 0 });
}

// saveSeq counts every change; persistedSeq is the last revision this device really stored. A copy that can no longer
// be stored after it was stored once (a failed write, or another tab or window changed the saved play) becomes its own
// play: a new play ID that records where it split off. Its exports then never outrank the stored play, and the
// answers it shares with that play are marked `inherited`, so an importer counts them once.
function forkRound(round, newPlayId) {
  if (round.persistedSeq === 0 || round.forkedFrom) return false;   // never stored, or already split off
  round.forkedFrom = { play_id: round.playId, save_seq: round.persistedSeq };
  round.inherited = round.persistedAnswered;
  round.playId = newPlayId;
  return true;
}

// Toss-ups, bonuses and overall: correct out of answered. Left-out slots are in no denominator.
function splitScore(round) {
  const tally = role => {
    const answered = round.questions.map((q, i) => ({ q, r: round.results[i] }))
      .filter(x => x.r && (!role || x.q.role === role));
    return { correct: answered.filter(x => x.r.outcome === 'correct').length, attempted: answered.length };
  };
  return { tossup: tally('TU'), bonus: tally('BN'), overall: tally(null) };
}

const answeredCount = round => round.results.filter(Boolean).length;

// What is kept on this device between visits. No names or personal details.
function roundState(round, now = new Date()) {
  return { v: 2, roundId: round.roundId, playId: round.playId, saveSeq: round.saveSeq,
           ids: round.questions.map(q => q.id), content: roundFingerprint(round.questions), index: round.index, revealed: round.revealed,
           results: round.results, issues: round.issues || [], issueTimes: round.issueTimes || [], startedAt: round.startedAt,
           endedAt: round.endedAt, completedOn: round.completedOn, savedAt: now.toISOString() };
}

// A saved round, or null if it does not match this round's questions (for example after a content update).
function restoreRound(manifest, state) {
  const { questions } = historicalQuestions(manifest);
  if (!state || state.v !== 2 || state.roundId !== manifest.id || typeof state.playId !== 'string') return null;
  if (!Array.isArray(state.ids) || state.ids.join() !== questions.map(q => q.id).join()) return null;
  if (state.content !== roundFingerprint(questions)) return null;   // same IDs but changed wording or key
  const n = questions.length;
  const results = Array.isArray(state.results) ? state.results : null;
  if (!results || !Number.isInteger(state.index) || state.index < 0 || state.index > n || results.length > n) return null;
  const valid = results.every((r, i) => r && MARKS[r.outcome] && (!r.mark || MARKS[r.outcome].includes(r.mark)) &&
    (!r.choice || (questions[i].options && questions[i].options[r.choice])));
  if (!valid || results.length < state.index) return null;
  const issues = Array.isArray(state.issues) ? state.issues.map(x => (ISSUES.includes(x) ? x : null)) : [];
  const issueTimes = Array.isArray(state.issueTimes) ? state.issueTimes.map(x => (typeof x === 'string' ? x : null)) : [];
  return Object.assign(newRound(questions, 'Historical', null), {
    roundId: manifest.id, playId: state.playId, saveSeq: Number(state.saveSeq) || 0,
    persistedSeq: Number(state.saveSeq) || 0, persistedAnswered: results.filter(Boolean).length, forkedFrom: null, inherited: 0,
    index: state.index, revealed: state.index < n && !!state.revealed, results, issues, issueTimes,
    startedAt: state.startedAt || null, endedAt: state.endedAt || null, completedOn: state.completedOn || null });
}

const tally = t => `${t.correct}/${t.attempted}`;

// Plain text for one historical round, like "Copy round" for drills.
function historicalText(manifest, round, release, status) {
  const split = splitScore(round);
  const at = new Map(round.questions.map((q, i) => [q.id, i]));
  const omitted = manifest.slots.filter(s => s.omitted);
  const lines = manifest.slots.map(slot => {
    const head = `${slot.number} ${slot.role} ${slot.id}`;
    if (slot.omitted) return `${head}: left out`;
    const i = at.get(slot.id);
    const result = round.results[i];
    if (!result) return `${head}: not reached`;
    const chose = result.outcome === 'missed' && result.choice ? ` (chose ${result.choice})` : '';
    const issue = issueAt(round, i);
    return `${head}: ${OUTCOME_LABEL[result.outcome]}${chose}${result.mark ? ` [${result.mark}]` : ''}${issue ? ` {Issue: ${issue}}` : ''}`;
  });
  const issues = issueCount(round);
  return [
    `NSB Historical Round: ${roundTitle(manifest)}`,
    `Status: ${status === 'finished' ? 'finished' : status === 'in_progress'
      ? `in progress (${answeredCount(round)} of ${round.questions.length} answered)` : 'left before the end'}`,
    `Toss-ups ${tally(split.tossup)} · Bonuses ${tally(split.bonus)} · Overall ${tally(split.overall)}`,
    ...lines,
    ...(omitted.length ? [`Left out in screening, not counted: ${omitted.map(slotName).join(', ')}`] : []),
    ...(issues ? [`Question issues: ${issues} (in { }: a problem with the question, not a knowledge gap)`] : []),
    'Marks in [ ] were chosen after the round. No mark means none was chosen.',
    `Date: ${round.completedOn || localDate(new Date())}`,
    `Bank: ${release || 'unlabeled'}`,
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
  ai_text_reviewed: 'official question, screened by computer and AI text review, not checked by a person',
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
function fnv1a32(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return `fnv1a32:${h.toString(16).padStart(8, '0')}`;
}
const contentHash = q => fnv1a32(JSON.stringify([q.question, q.options || null, q.answer]));

// One fingerprint for a whole round: every playable question's ID and content hash, in order. Saved progress is
// restored only onto exactly the same content, so a recorded verdict can never sit beside a changed answer key.
const roundFingerprint = questions => fnv1a32(questions.map(q => `${q.id}=${contentHash(q)}`).join('|'));

// A random session ID, e.g. "S20261221-4f9a0c1d". `randomHex` gives eight hex digits.
const sessionIdFor = (now, randomHex) => `S${localDate(now).replace(/-/g, '')}-${randomHex}`;

// session: { id, startedAt, exportSeq }
// entries: every round in the order played, finished or left early:
//   topic drill:      { topicName, topicId, subject, level, mode, topicNames, round, left, leftAt }
//   historical round: { mode: 'historical_round', manifest, release, round, status, leftAt }
//     status: 'in_progress' (saved, can be resumed), 'finished' or 'left_early' (restarted or cleared)
// A historical round with nothing answered is left out while it can still be resumed. Once restarted or cleared it is
// listed, with the question that was on screen as skipped.
// A topic-drill round's ID is given when it starts (round.roundId), so it never depends on which rounds are listed.
function sessionRecord(entries, release, session, now = new Date()) {
  const earlier = new Map();   // question ID -> attempt IDs so far in this session
  const kept = entries.filter(e => e.mode !== 'historical_round' || e.status !== 'in_progress' || answeredCount(e.round) > 0);
  const rounds = kept.map((e, r) => {
    if (e.mode === 'historical_round') return historicalRecord(e, r + 1, earlier, now);
    const roundId = e.round.roundId || `${session.id}-R${r + 1}`;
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
        classified_during: result && result.mark ? 'play' : null,
        issue: issueAt(e.round, i) || null,
        answered_at: (result && result.at) || null,
        classification_updated_at: classificationTime(e.round, i),
        issue_updated_at: issueTime(e.round, i),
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
    summary: sessionSummary(rounds),
    rounds,
  };
}

// Totals that count each play once and each attempt once, by the documented import rules:
// - a split-off copy and the play it split from are one play (grouped by forked_from.play_id, else round_id); the play
//   is finished if any copy is, else in progress if any copy is, else left early;
// - an attempt_id that appears more than once counts once, combined field by field (mergeAttempt).
// The app shows these same totals on screen, in the coaching report and in the JSON.
function sessionSummary(rounds) {
  const groups = new Map();
  rounds.forEach(r => {
    const key = r.forked_from ? r.forked_from.play_id : r.round_id;
    groups.set(key, [...(groups.get(key) || []), r]);
  });
  const statusOf = copies => ['finished', 'in_progress', 'left_early'].find(s => copies.some(r => r.status === s));
  const latest = effectiveAttempts(rounds);   // attempt_id -> effective attempt
  const finishedIds = new Set();
  groups.forEach(copies => {
    const status = statusOf(copies);
    copies.forEach(r => r.attempts.forEach(a => {
      if (status === 'finished' && r.status === 'finished') finishedIds.add(a.attempt_id);
    }));
  });
  const counted = [...finishedIds].map(id => latest.get(id));
  const statuses = [...groups.values()].map(statusOf);
  return {
    rounds_finished: statuses.filter(s => s === 'finished').length,
    rounds_left_early: statuses.filter(s => s === 'left_early').length,
    rounds_in_progress: statuses.filter(s => s === 'in_progress').length,
    correct_in_finished_rounds: counted.filter(a => a.outcome === 'correct').length,
    questions_in_finished_rounds: counted.length,
    question_issues: [...latest.values()].filter(a => a.issue).length,
  };
}

// One historical round. Its IDs come from the play, not the page session: the round is saved on the device and can
// be resumed after a reload, so the same play may appear in exports of several sessions. save_seq orders them.
function historicalRecord(e, sequence, earlier, now) {
  const { manifest, round } = e;
  const at = new Map(round.questions.map((q, i) => [q.id, i]));
  const skippedAt = e.status === 'left_early' && !round.results[round.index] ? round.index : -1;
  const attempts = [];
  const slots = manifest.slots.map(slot => {
    const base = { number: slot.number, role: slot.role === 'TU' ? 'tossup' : 'bonus', id: slot.id };
    if (slot.omitted) return { ...base, status: 'left_out', reason: 'problem found in screening' };
    const i = at.get(slot.id);
    const q = round.questions[i];
    const result = round.results[i];
    if (!result && i !== skippedAt) return { ...base, status: 'not_reached' };
    // A split-off copy's shared answers keep the original play's attempt IDs: one answer, one identity, in every copy.
    const shared = i < (round.inherited || 0);
    const attemptId = `${shared ? round.forkedFrom.play_id : round.playId}-${slot.role}${slot.number}`;
    const before = (earlier.get(q.id) || []).filter(x => x !== attemptId);
    earlier.set(q.id, [...before, attemptId]);
    attempts.push({
      attempt_id: attemptId,
      position: i + 1,
      inherited: shared,
      role: base.role,
      number: slot.number,
      tossup_left_out: q.role === 'BN' ? q.tossupOmitted : null,
      question: {
        id: q.id,
        content_hash: contentHash(q),
        provenance: q.provenance || 'official',
        check: q.check,
        level: manifest.level,
        subject: `${manifest.level} ${q.subject}`,
        topics: [],
        difficulty: null,
        difficulty_basis: null,
        source: sourceFromId(q.id),
        text: q.question,
        options: q.options || null,
        answer: q.answer,
      },
      outcome: result ? OUTCOME_CODE[result.outcome] : 'skipped',
      response: result && result.choice ? { kind: 'choice', choice: result.choice, text: q.options[result.choice] }
        : result && result.outcome !== 'passed' ? { kind: 'self_assessed' }
        : { kind: 'none' },
      classification: (result && result.mark) || null,
      classified_during: result && result.mark ? 'review' : null,
      issue: issueAt(round, i) || null,
      answered_at: (result && result.at) || null,
      classification_updated_at: classificationTime(round, i),
      issue_updated_at: issueTime(round, i),
      earlier_attempts_this_session: before,
    });
    return { ...base, status: result ? 'answered' : 'skipped', attempt_id: attemptId };
  });
  const split = splitScore(round);
  return {
    round_id: round.playId,
    sequence,
    mode: 'historical_round',
    status: e.status,
    subject: null,
    topic: null,
    round_type: 'Historical',
    target: null,
    size: round.questions.length,
    started_at: round.startedAt || null,
    ended_at: e.status === 'finished' ? (round.endedAt || null) : e.status === 'left_early' ? (e.leftAt || null) : null,
    // As for drills: the day it finished or was left, else the day it started. Never the export day.
    local_date: round.completedOn || e.leftOn || (round.startedAt ? localDate(new Date(round.startedAt)) : localDate(now)),
    score: { correct: split.overall.correct, attempted: attempts.length },
    play_id: round.playId,
    save_seq: round.saveSeq || 0,
    forked_from: round.forkedFrom || null,
    content_release: e.release || 'unlabeled',
    source: { round: manifest.id, title: roundTitle(manifest), year: manifest.year, level: manifest.level,
              round_label: manifest.round },
    printed: { tossups: manifest.printed.TU, bonuses: manifest.printed.BN },
    scores: split,
    left_out: slots.filter(x => x.status === 'left_out').length,
    not_reached: slots.filter(x => x.status === 'not_reached').length,
    slots,
    attempts,
  };
}

// The result lines of one attempt: confidence and issue as they stand after combining every copy of the attempt
// (effectiveAttempts), saying when a value came from another copy, so two copies never disagree.
const judgedLines = effective => (r, own) => {
  const a = effective.get(own.attempt_id);
  // A value comes from another copy only if that copy changed it later than this one did.
  const later = key => (a[key] || '') > (own[key] || '');
  const fromMark = later('classification_updated_at') ? ` (latest change, made in ${a.from_classification})` : '';
  const fromIssue = later('issue_updated_at') ? ` (latest change, made in ${a.from_issue})` : '';
  return [`Result: ${OUTCOME_TEXT[a.outcome]} · Confidence: ${a.classification || 'none'}${fromMark}`,
          ...(a.issue ? [`Question issue: ${a.issue}${fromIssue}`]
            : fromIssue ? [`Question issue: none (withdrawn in ${a.from_issue})`] : [])];
};

function coachingText(record) {
  const s = record.summary;
  const judged = judgedLines(effectiveAttempts(record.rounds));
  const out = [
    'NSB practice report (self-contained: every question is written out in full)',
    `Session ${record.session_id} · exported ${record.exported_at.slice(0, 10)} · question catalog ${record.catalog_release}`,
    `Rounds finished: ${s.rounds_finished}, score ${s.correct_in_finished_rounds}/${s.questions_in_finished_rounds}` +
      (s.rounds_left_early ? ` · rounds left early: ${s.rounds_left_early}` : '') +
      (s.rounds_in_progress ? ` · historical rounds in progress: ${s.rounds_in_progress}` : '') +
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
  if (record.rounds.some(r => r.mode === 'historical_round')) out.push(
    '- Historical round: a whole official round in its original order. Every bonus is played whatever happened on its toss-up',
    '  (in a match only the team that won the toss-up hears it). Left-out questions had a problem found in screening and are',
    '  not counted. Confidence in a historical round was chosen in the review after the round.');
  record.rounds.forEach(r => {
    if (r.mode === 'historical_round') { historicalCoaching(out, r, record.rounds.length, judged); return; }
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
        ...judged(r, a));
    });
  });
  return out.join('\n');
}

const playerAnswer = a => a.response.kind === 'choice' ? `${a.response.choice}) ${a.response.text}`
  : a.response.kind === 'self_assessed' ? 'not recorded (short answer, self-assessed)'
  : a.outcome === 'passed' ? 'none (passed)' : 'none (skipped)';

function historicalCoaching(out, r, count, judged) {
  const status = { finished: 'finished', in_progress: 'in progress (saved, not finished)', left_early: 'left before the end' };
  const named = list => list.map(x => `${x.role === 'tossup' ? 'Toss-up' : 'Bonus'} ${x.number}`).join(', ');
  const leftOut = r.slots.filter(x => x.status === 'left_out');
  const notReached = r.slots.filter(x => x.status === 'not_reached');
  out.push('', '='.repeat(60),
    `Round ${r.sequence} of ${count} · Historical round · ${status[r.status] || r.status}`,
    `${r.source.title} (official round, original order) · Round ID ${r.round_id} · questions ${r.content_release}`,
    `Date ${r.local_date} · Toss-ups ${tally(r.scores.tossup)} · Bonuses ${tally(r.scores.bonus)} · Overall ${tally(r.scores.overall)}`,
    `Printed: ${r.printed.tossups} toss-ups and ${r.printed.bonuses} bonuses · playable ${r.size} · left out ${r.left_out}` +
      (r.not_reached ? ` · not reached ${r.not_reached}` : ''),
    ...(r.forked_from ? [`Split-off copy of ${r.forked_from.play_id} (from its save ${r.forked_from.save_seq}): a save failed or ` +
      'another tab changed the saved round. Answers marked "shared" are the same attempts as in that copy (same attempt ID) ' +
      'and are counted once. Confidence and question issues show the latest change made in either copy.'] : []),
    ...(leftOut.length ? [`Left out in screening (not counted): ${named(leftOut)}`] : []),
    ...(notReached.length ? [`Not reached: ${notReached.length} question${notReached.length === 1 ? '' : 's'}, ` +
      `from ${named(notReached.slice(0, 1))} to the end of the round`] : []),
    '='.repeat(60));
  r.attempts.forEach(a => {
    const q = a.question;
    out.push('',
      `${a.role === 'tossup' ? 'Toss-up' : 'Bonus'} ${a.number} (question ${a.position} of ${r.size}) · Attempt ${a.attempt_id} · ID ${q.id}` +
        (a.inherited ? ` · shared with ${r.forked_from.play_id}` : '') +
        (a.earlier_attempts_this_session.length ? ` · Seen earlier: ${a.earlier_attempts_this_session.join(', ')}` : ''),
      ...(a.tossup_left_out ? ['(Its toss-up was left out in screening; this bonus stands on its own.)'] : []),
      `Subject: ${q.subject} (${LEVEL_LABEL[q.level] || q.level})`,
      `Source: ${sourceText(q.source)} · ${CHECK_TEXT[q.check] || q.check}`,
      `Question: ${q.text}`,
      ...(q.options ? Object.entries(q.options).map(([l, t]) => `  ${l}) ${t}`) : []),
      `Official answer: ${q.answer}`,
      `Player's answer: ${playerAnswer(a)}`,
      ...judged(r, a));
  });
}
