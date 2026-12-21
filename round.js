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
  return { questions, type, target, index: 0, revealed: false, results: [], completedOn: null };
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
  round.results[round.index] = { outcome: letter === q.answer[0] ? 'correct' : 'missed', choice: letter };
  return true;
}

// Pass: earns nothing, shows the answer and cannot be changed.
function pass(round) {
  if (isFinished(round) || round.revealed) return false;
  round.revealed = true;
  round.results[round.index] = { outcome: 'passed' };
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
  round.results[round.index] = { outcome };               // new verdict: any old mark is dropped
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

function next(round, now = new Date()) {
  if (isFinished(round) || !currentResult(round)) return false;
  round.index++;
  round.revealed = false;
  if (isFinished(round)) round.completedOn = localDate(now);
  return true;
}

const score = round => round.results.filter(r => r.outcome === 'correct').length;

const OUTCOME_LABEL = { correct: 'Got it', missed: 'Missed', passed: 'Passed' };

// Plain text for pasting into a message or notes. It holds no personal details.
// `release` names the version of questions.json, so answers can be looked up later.
function resultsText(topicName, round, target, release) {
  const total = round.questions.length;
  const lines = round.questions.map((q, i) => {
    const { outcome, choice, mark } = round.results[i];
    const chose = outcome === 'missed' && choice ? ` (chose ${choice})` : '';
    return `${i + 1}. ${q.id}: ${OUTCOME_LABEL[outcome]}${chose}${mark ? ` [${mark}]` : ''}`;
  });
  return [
    `Space Drills: ${topicName}`,
    `Score ${score(round)}/${total}, target ${target}/${total}`,
    ...lines,
    `Round: ${round.type || 'not recorded'}`,
    `Date: ${round.completedOn || 'not recorded'}`,
    `Bank: ${release || 'unlabeled'}`,
  ].join('\n');
}

// Every finished round since the page was loaded, oldest first.
// Each entry: { topicName, round }. Each round keeps its own target.
function sessionText(finished, release) {
  const points = finished.reduce((sum, f) => sum + score(f.round), 0);
  const total  = finished.reduce((sum, f) => sum + f.round.questions.length, 0);
  const count  = finished.length;
  return [
    'Space Drills session',
    `Rounds: ${count}, score ${points}/${total}`,
    `Bank: ${release || 'unlabeled'}`,
    'Marks in [ ] are optional. No mark means none was chosen.',
    ...finished.map((f, i) =>
      `\n--- Round ${i + 1} of ${count} ---\n${resultsText(f.topicName, f.round, f.round.target, release)}`),
  ].join('\n');
}
