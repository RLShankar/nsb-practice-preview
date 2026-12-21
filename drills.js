'use strict';

// Screens for the space drills. Everything lives in memory: nothing is saved.

const $ = id => document.getElementById(id);

let topics = [];
let release = '';       // version label of questions.json
let topic  = null;
let round  = null;
let target = 4;
let lastIds = [];        // IDs of the round just played
const seen = new Set();  // every question shown since the page was loaded
let finished = [];       // every finished round, oldest first: { topicName, round }
let copyTurn = 0;        // goes up on every copy and every new screen

// ── Helpers ─────────────────────────────────────────────────────────────────

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// Buttons change places between steps, so a fast double tap could land on the
// next button by accident. Ignore taps for a moment after the buttons change.
const SETTLE_MS = 350;
let settledAt = 0;
const settle = () => { settledAt = Date.now() + SETTLE_MS; };
function onTap(id, action) {
  $(id).addEventListener('click', () => { if (Date.now() >= settledAt) action(); });
}

function showScreen(name) {
  ['topics', 'repeat', 'question', 'results'].forEach(s => { $(`screen-${s}`).hidden = s !== name; });
  copyTurn++;  // a copy still in progress must not write on the new screen
  settle();
  window.scrollTo(0, 0);
  $(`screen-${name}`).querySelector('h1').focus({ preventScroll: true });
}

const unseenCount = t => t.questions.filter(q => !seen.has(q.id)).length;

// ── Topics ──────────────────────────────────────────────────────────────────

function showTopics() {
  round = null;
  $('topic-list').replaceChildren(...topics.map(t => {
    const button = el('button', 'topic');
    button.type = 'button';
    button.append(el('span', 'topic-name', t.name), el('span', 'topic-left', `${unseenCount(t)} new`));
    button.addEventListener('click', () => {
      if (Date.now() < settledAt) return;
      topic = t;
      lastIds = [];
      startStandard();
    });
    return button;
  }));
  showTarget();
  showSession();
  showScreen('topics');
}

function showSession() {
  const count = finished.length;
  $('session').hidden = count === 0;
  const points = finished.reduce((sum, f) => sum + score(f.round), 0);
  const total  = finished.reduce((sum, f) => sum + f.round.questions.length, 0);
  $('session-summary').textContent =
    `${count} finished round${count === 1 ? '' : 's'}, score ${points}/${total}.`;
  $('session-confirm').hidden = true;
  $('session-note').textContent = '';
  $('session-text').hidden = true;
}

// Forget everything, as a reload would, so the next learner starts fresh.
function newSession() {
  finished = [];
  seen.clear();
  lastIds = [];
  target = 4;
  clearResults();
  showTopics();
}

// Remove the last learner's results from the page, not just hide them.
function clearResults() {
  ['r-review', 'r-ids', 'q-options', 'q-answer', 'mark-list'].forEach(id => $(id).replaceChildren());
  ['r-score', 'r-target', 'copy-note', 'session-note', 'q-count', 'q-text', 'q-id', 'repeat-text']
    .forEach(id => { $(id).textContent = ''; });
  ['copy-text', 'session-text'].forEach(id => { $(id).value = ''; $(id).hidden = true; });
  $('q-answer').className = 'answer';
  delete $('marks').dataset.outcome;   // so the marks are rebuilt, unselected, next time
  $('copy-session').textContent = 'Copy session';
}

function showTarget() {
  $('target-value').textContent = `${target} of ${ROUND_SIZE}`;
  $('target-down').disabled = target <= 1;
  $('target-up').disabled = target >= ROUND_SIZE;
}

// ── Starting a round ────────────────────────────────────────────────────────

function startStandard() {
  const questions = standardRound(topic.questions, seen);
  const type = unseenCount(topic) === topic.questions.length ? 'Initial' : 'Another';
  if (questions) startRound(questions, type);
  else showRepeatChoice();
}

function showRepeatChoice() {
  const left = unseenCount(topic);
  const have = left === 0 ? 'You have seen every question'
    : `Only ${left} new question${left === 1 ? ' is' : 's are'} left`;
  $('repeat-text').textContent =
    `${have} in ${topic.name}. Another round would repeat ${ROUND_SIZE - left} you have already seen.`;
  showScreen('repeat');
}

function startRound(questions, type) {
  round = newRound(questions, type, target);
  lastIds = questions.map(q => q.id);
  showQuestion();
}

// ── Question ────────────────────────────────────────────────────────────────

function showQuestion() {
  const q = currentQuestion(round);
  seen.add(q.id);

  $('q-count').textContent = `${topic.name} · ${round.index + 1} of ${round.questions.length}`;
  $('q-text').textContent = q.question;
  $('q-id').textContent = q.id;
  $('leave-confirm').hidden = true;

  $('q-options').replaceChildren(...Object.entries(q.options || {}).map(([letter, text]) => {
    const button = el('button', 'option');
    button.type = 'button';
    button.dataset.letter = letter;
    button.append(el('span', 'letter', letter), el('span', '', text));
    button.addEventListener('click', () => {
      if (Date.now() >= settledAt && choose(round, letter)) { settle(); updateQuestion(); }
    });
    return button;
  }));

  updateQuestion();
  showScreen('question');
}

// Draw the parts that change after a tap.
function updateQuestion() {
  const q = currentQuestion(round);
  const result = currentResult(round);
  const isShort = !q.options;
  const passed = result && result.outcome === 'passed';

  $('q-prompt').hidden = !isShort || round.revealed;
  $('before').hidden = round.revealed;
  $('show-answer').hidden = !isShort;
  $('judging').hidden = !(isShort && round.revealed && !passed);
  $('got-it').setAttribute('aria-pressed', String(result?.outcome === 'correct'));
  $('missed-it').setAttribute('aria-pressed', String(result?.outcome === 'missed'));
  $('next').hidden = !result;
  $('next').textContent = round.index === round.questions.length - 1 ? 'See results' : 'Next';

  showOptions(q, result);
  showKey(q, result, isShort, passed);
  showMarks(result);
}

// Multiple-choice buttons. Safe to call again: each tick or cross is drawn once.
function showOptions(q, result) {
  $('q-options').querySelectorAll('button').forEach(button => {
    const isAnswer = button.dataset.letter === q.answer[0];
    const isChoice = button.dataset.letter === result?.choice;
    button.disabled = round.revealed;
    button.querySelector('.mark')?.remove();
    if (!round.revealed) return;
    button.classList.toggle('right', isAnswer);
    button.classList.toggle('wrong', isChoice && !isAnswer);
    if (isAnswer) button.append(el('span', 'mark', '✓ Answer'));
    else if (isChoice) button.append(el('span', 'mark', '✗ Yours'));
  });
}

// The optional marks for this outcome. Next works whether or not one is chosen.
function showMarks(result) {
  const box = $('marks');
  box.hidden = !result;
  if (!result) return;
  if (box.dataset.outcome !== result.outcome) {   // rebuild only when the outcome changes
    box.dataset.outcome = result.outcome;
    $('mark-list').replaceChildren(...MARKS[result.outcome].map(mark => {
      const button = el('button', 'mark-btn', mark);
      button.type = 'button';
      button.addEventListener('click', () => {
        if (Date.now() >= settledAt && setMark(round, mark)) showMarks(currentResult(round));
      });
      return button;
    }));
  }
  $('mark-list').querySelectorAll('button').forEach(button => {
    button.setAttribute('aria-pressed', String(button.textContent === result.mark));
  });
}

function showKey(q, result, isShort, passed) {
  const box = $('q-answer');
  if (!round.revealed) {
    box.className = 'answer';
    box.replaceChildren();
    return;
  }
  // Short answers get no verdict here: the Got it / Missed it buttons show it.
  const verdict = passed ? 'Passed' : isShort ? '' : result.outcome === 'correct' ? 'Correct' : 'Not this time';
  box.className = `answer ${verdict ? result.outcome : ''}`;
  const key = el('p', 'key', `Answer: ${q.answer}`);
  if (box.querySelector('.key')?.textContent === key.textContent) return;  // avoid reading it aloud twice
  box.replaceChildren(...(verdict ? [el('p', 'verdict', verdict)] : []), key);
}

// ── Results ─────────────────────────────────────────────────────────────────

function showResults() {
  const points = score(round);
  const total = round.questions.length;
  $('r-score').textContent = `Score ${points}/${total}`;
  $('r-target').textContent = `Target ${target}/${total}${points >= target ? ' reached!' : ''}`;

  const toReview = round.questions
    .map((q, i) => ({ q, result: round.results[i] }))
    .filter(({ result }) => result.outcome !== 'correct');
  $('r-review-wrap').hidden = toReview.length === 0;
  $('r-review').replaceChildren(...toReview.map(({ q, result }) => {
    const card = el('div', 'review');
    const heading = OUTCOME_LABEL[result.outcome] + (result.mark ? ` · ${result.mark}` : '');
    card.append(el('p', 'outcome', heading), el('p', '', q.question));
    if (result.choice) card.append(el('p', 'note', `Your answer: ${result.choice}) ${q.options[result.choice]}`));
    card.append(el('p', 'key', `Answer: ${q.answer}`), el('p', 'note', `ID ${q.id}`));
    return card;
  }));

  $('r-ids').replaceChildren(...round.questions.map((q, i) =>
    el('li', '', [q.id, OUTCOME_LABEL[round.results[i].outcome], round.results[i].mark]
      .filter(Boolean).join(' · '))));
  $('copy-note').textContent = '';
  $('copy-text').hidden = true;
  const count = finished.length;
  $('copy-session').textContent = count > 1 ? `Copy session (${count} rounds)` : 'Copy session';
  $('copy-session-note').textContent =
    'The session holds every finished round, until you reload or close this page.';

  const harder = harderRound(topic.questions, seen, countHard(round.questions));
  $('harder-round').disabled = !harder;
  $('harder-note').hidden = !!harder;
  $('harder-note').textContent = unseenCount(topic) < ROUND_SIZE
    ? 'No harder round: fewer than five new questions are left in this topic.'
    : 'No harder round: not enough new hard questions are left in this topic.';

  showScreen('results');
}

// Copying can finish late, after the screen has changed or another copy has
// started. Only the latest copy on the current screen may report back.
async function copyText(text, what, noteId, textId) {
  const turn = ++copyTurn;
  try {
    await navigator.clipboard.writeText(text);
    if (turn !== copyTurn) return;
    $(noteId).textContent = `Copied ${what}.`;
    $(textId).hidden = true;
    $(textId).value = '';
  } catch {
    if (turn !== copyTurn) return;
    $(noteId).textContent = 'Could not copy automatically. Select the text below to copy it.';
    $(textId).value = text;
    $(textId).hidden = false;
    $(textId).select();
  }
}

const roundText    = () => resultsText(topic.name, round, round.target, release);
const sessionCount = () => `the session (${finished.length} round${finished.length === 1 ? '' : 's'})`;

// ── Buttons ─────────────────────────────────────────────────────────────────

onTap('show-answer', () => { if (showAnswer(round)) { settle(); updateQuestion(); } });
onTap('pass',        () => { if (pass(round)) { settle(); updateQuestion(); } });
onTap('got-it',      () => { if (judge(round, true)) updateQuestion(); });
onTap('missed-it',   () => { if (judge(round, false)) updateQuestion(); });
onTap('next', () => {
  if (!next(round)) return;
  if (isFinished(round)) {
    finished.push({ topicName: topic.name, round });
    showResults();
  }
  else showQuestion();
});

onTap('leave',     () => { $('leave-confirm').hidden = false; });
onTap('leave-no',  () => { $('leave-confirm').hidden = true; });
onTap('leave-yes', showTopics);

onTap('another-round', startStandard);
onTap('harder-round', () => {
  const questions = harderRound(topic.questions, seen, countHard(round.questions));
  if (questions) startRound(questions, 'Harder');
});
onTap('another-topic', showTopics);
onTap('repeat-play', () => startRound(replayRound(topic.questions, seen, lastIds), 'Another (with repeats)'));
onTap('repeat-topics', showTopics);
onTap('copy', () => copyText(roundText(), 'this round', 'copy-note', 'copy-text'));
onTap('copy-session', () =>
  copyText(sessionText(finished, release), sessionCount(), 'copy-note', 'copy-text'));
onTap('session-copy', () =>
  copyText(sessionText(finished, release), sessionCount(), 'session-note', 'session-text'));
onTap('session-new',     () => { $('session-confirm').hidden = false; });
onTap('session-new-no',  () => { $('session-confirm').hidden = true; });
onTap('session-new-yes', newSession);

$('target-down').addEventListener('click', () => { target = Math.max(1, target - 1); showTarget(); });
$('target-up').addEventListener('click', () => { target = Math.min(ROUND_SIZE, target + 1); showTarget(); });

fetch('questions.json')
  .then(response => {
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  })
  .then(data => { topics = data.topics; release = data.release; showTopics(); })
  .catch(error => { console.error(error); $('load-error').hidden = false; });
