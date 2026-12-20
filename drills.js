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
  showScreen('topics');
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
  round = newRound(questions, type);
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

  $('q-options').querySelectorAll('button').forEach(button => {
    const isAnswer = button.dataset.letter === q.answer[0];
    const isChoice = button.dataset.letter === result?.choice;
    button.disabled = round.revealed;
    if (!round.revealed) return;
    button.classList.toggle('right', isAnswer);
    button.classList.toggle('wrong', isChoice && !isAnswer);
    if (isAnswer) button.append(el('span', 'mark', '✓ Answer'));
    else if (isChoice) button.append(el('span', 'mark', '✗ Yours'));
  });

  showKey(q, result, isShort, passed);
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
    card.append(el('p', 'outcome', OUTCOME_LABEL[result.outcome]), el('p', '', q.question));
    if (result.choice) card.append(el('p', 'note', `Your answer: ${result.choice}) ${q.options[result.choice]}`));
    card.append(el('p', 'key', `Answer: ${q.answer}`), el('p', 'note', `ID ${q.id}`));
    return card;
  }));

  $('r-ids').replaceChildren(...round.questions.map((q, i) =>
    el('li', '', `${q.id} · ${OUTCOME_LABEL[round.results[i].outcome]}`)));
  $('copy-note').textContent = '';
  $('copy-text').hidden = true;

  const harder = harderRound(topic.questions, seen, countHard(round.questions));
  $('harder-round').disabled = !harder;
  $('harder-note').hidden = !!harder;
  $('harder-note').textContent = unseenCount(topic) < ROUND_SIZE
    ? 'No harder round: fewer than five new questions are left in this topic.'
    : 'No harder round: not enough new hard questions are left in this topic.';

  showScreen('results');
}

async function copyResults() {
  const copiedRound = round;  // copying can finish late, after another round has started
  const text = resultsText(topic.name, round, target, release);
  try {
    await navigator.clipboard.writeText(text);
    if (round !== copiedRound) return;
    $('copy-note').textContent = 'Copied.';
  } catch {
    if (round !== copiedRound) return;
    $('copy-note').textContent = 'Could not copy automatically. Select the text below to copy it.';
    $('copy-text').value = text;
    $('copy-text').hidden = false;
    $('copy-text').select();
  }
}

// ── Buttons ─────────────────────────────────────────────────────────────────

onTap('show-answer', () => { if (showAnswer(round)) { settle(); updateQuestion(); } });
onTap('pass',        () => { if (pass(round)) { settle(); updateQuestion(); } });
onTap('got-it',      () => { if (judge(round, true)) updateQuestion(); });
onTap('missed-it',   () => { if (judge(round, false)) updateQuestion(); });
onTap('next', () => {
  if (!next(round)) return;
  if (isFinished(round)) showResults();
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
onTap('copy', copyResults);

$('target-down').addEventListener('click', () => { target = Math.max(1, target - 1); showTarget(); });
$('target-up').addEventListener('click', () => { target = Math.min(ROUND_SIZE, target + 1); showTarget(); });

fetch('questions.json')
  .then(response => {
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  })
  .then(data => { topics = data.topics; release = data.release; showTopics(); })
  .catch(error => { console.error(error); $('load-error').hidden = false; });
