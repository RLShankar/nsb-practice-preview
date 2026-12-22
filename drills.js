'use strict';

// Screens for topic drills and historical rounds. Drills live in memory only. A historical round in progress is
// saved in this browser (localStorage, this device only) so it can be resumed; nothing is ever sent anywhere.

const $ = id => document.getElementById(id);

let subjects = [];      // [{ id, name, level, topics, questions, topicCount }]: Space (HS) first, then the others
let subject = null;
let topics = [];        // topics of the chosen subject
let release = '';       // version label of questions.json
let topic  = null;
let round  = null;
let target = 4;
let lastIds = [];        // IDs of the round just played
const seen = new Set();  // every question shown since the page was loaded
let finished = [];       // every finished round, oldest first: { topicName, subject, round }
let played = [];         // the same rounds plus any left early, in order, for the coaching report
let session = newSessionInfo();  // { id, startedAt, exportSeq }: labels exports; not linked to the player
let copyTurn = 0;        // goes up on every copy and every new screen
let mode = 'drill';      // 'drill' or 'historical': what the question screen is playing
let manifests = [];      // historical rounds from rounds.json
let roundsRelease = '';  // version label of rounds.json
let roundsFailed = false;
let manifest = null;     // the historical round being played or reviewed
let hEntry = null;       // its entry in `played`
let hFilter = 'all';     // review list: 'all' or 'misses'
let storeOk = true;      // false if this browser refuses to save

// ── Helpers ─────────────────────────────────────────────────────────────────

// A random label for this session, so exports of the same session can be recognised. Not linked to the player.
// Eight random hex digits. A function declaration, because the session below is created before this line runs.
function randomHex() {
  return [...crypto.getRandomValues(new Uint8Array(4))].map(b => b.toString(16).padStart(2, '0')).join('');
}
function newSessionInfo() {
  const now = new Date();
  return { id: sessionIdFor(now, randomHex()), startedAt: now.toISOString(), exportSeq: 0, roundCount: 0 };
}
// A random label for one play of a historical round, e.g. "H20261221-4f9a0c1d". It stays the same across reloads.
const newPlayId = () => sessionIdFor(new Date(), randomHex()).replace(/^S/, 'H');

// Everything the coaching report needs to know about the round being played.
const entryFor = (r, left) => ({
  topicName: topic.name, topicId: topic.id, subject: subjectTag(subject), level: subject.level, mode: 'topic_drill',
  topicNames: Object.fromEntries(subject.topics.map(t => [t.id, t.name])), round: r, left,
  leftAt: left ? new Date().toISOString() : null,
  leftOn: left ? localDate(new Date()) : null,   // the local date when the player left, kept for every later export
});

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
function tapButton(text, className, action) {
  const button = el('button', className, text);
  button.type = 'button';
  button.addEventListener('click', () => { if (Date.now() >= settledAt) action(); });
  return button;
}

function showScreen(name) {
  ['home', 'rounds', 'subjects', 'topics', 'repeat', 'question', 'results', 'hresults']
    .forEach(s => { $(`screen-${s}`).hidden = s !== name; });
  copyTurn++;  // a copy still in progress must not write on the new screen
  settle();
  window.scrollTo(0, 0);
  $(`screen-${name}`).querySelector('h1').focus({ preventScroll: true });
}

const unseenCount = t => t.questions.filter(q => !seen.has(q.id)).length;

const freshIn = questions => questions.filter(q => !seen.has(q.id)).length;

// How carefully a question was checked. The original Space questions have no label.
const CHECK_LABEL = {
  ai_text_reviewed: 'Official question · screened by computer and AI, not checked by a person',
  ai_pdf_checked: 'Official question · AI-checked against the original paper, not by a person',
  auto_screened:  'Official question · screened by computer, not checked by a person',
};

// A subject from questions.json. A question can sit in two topics; it is the same question in both,
// so playing it in one topic marks it seen everywhere.
function drillSubject(s) {
  const topics = s.topics.map(t => ({ id: t.id, name: t.name, questions: s.questions.filter(q => q.topics.includes(t.id)) }));
  return { id: s.id, name: s.name, level: s.level, questions: s.questions, topicCount: topics.length,
           topics: [...topics, { id: `${s.id}-mixed`, name: 'All topics (mixed)', questions: s.questions }] };
}

const LEVEL_NAME = { HS: 'High school', MS: 'Middle school' };
// Level and subject, as written in every export: "HS Space", "MS Physics".
const subjectTag = s => `${s.level} ${s.name}`;

// ── Home ────────────────────────────────────────────────────────────────────

function showHome() {
  round = null;
  mode = 'drill';
  $('home-session').append($('session'));
  showSession();
  showScreen('home');
}

// ── Saved historical rounds (this browser only) ─────────────────────────────

const STORE_KEY = 'nsb-practice-rounds-v1';

function loadStore() {
  try {
    const data = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
    return data && typeof data.plays === 'object' && data.plays ? data : { plays: {} };
  } catch { return { plays: {} }; }
}

// Writes, then reads back to make sure the browser really kept it.
function writeStore(data) {
  try {
    const text = Object.keys(data.plays).length ? JSON.stringify(data) : null;
    if (text) localStorage.setItem(STORE_KEY, text);
    else localStorage.removeItem(STORE_KEY);
    storeOk = localStorage.getItem(STORE_KEY) === text;
  } catch { storeOk = false; }
}

// Save the round being played or reviewed. Every change counts up save_seq, so the latest export of a play wins.
// A save goes ahead only over exactly the revision this copy last stored (or over nothing, if it never stored one).
// Otherwise another tab or window changed, cleared or restarted the saved play, and nothing is written, so a stale
// copy can never overwrite or bring back anything. After a failed write or such a conflict, a copy that was stored
// before splits off as its own play (forkRound) and stops saving; the player is told, and every answer stays in this
// session's exports. A copy never stored keeps trying, since no other copy of it can exist.
function saveRound() {
  round.saveSeq++;
  if (!round.saveStopped) {
    const data = loadStore();
    const stored = data.plays[round.roundId];
    const ours = stored ? stored.playId === round.playId && stored.saveSeq === round.persistedSeq : round.persistedSeq === 0;
    if (ours) {
      data.plays[round.roundId] = { ...roundState(round), status: hEntry.status === 'finished' ? 'finished' : 'in_progress' };
      writeStore(data);
    }
    if (ours && storeOk) {
      round.persistedSeq = round.saveSeq;
      round.persistedAnswered = answeredCount(round);
      round.saveProblem = '';
    } else {
      round.saveProblem = ours ? 'storage' : 'conflict';
      if (forkRound(round, newPlayId()) || !ours) round.saveStopped = true;
    }
  }
  showSaveProblem();
}

const SAVE_PROBLEM = {
  conflict: 'This round was changed or cleared in another tab or window, so progress here is no longer saved. ' +
            'Use Copy for coaching or Download if you want to keep it.',
  storage:  'This browser did not save your progress (private browsing, or storage full). ' +
            'Use Copy for coaching or Download before leaving if you want to keep it.',
};
function showSaveProblem() {
  const text = mode === 'historical' && round ? SAVE_PROBLEM[round.saveProblem] || '' : '';
  ['q-save', 'h-save'].forEach(id => { $(id).textContent = text; $(id).hidden = !text; });
}

// The leave confirmation promises a resume only when the last save really worked.
function leaveText() {
  if (mode !== 'historical') return 'Leave this round? It will not count in the score, but the questions answered so far ' +
    "stay in this session's coaching report and download until you tap New session.";
  return round.saveProblem ? 'Leave this round? Your latest answers were NOT saved on this device, so it cannot be ' +
    "resumed from here. They stay in this session's coaching report and download until you tap New session."
    : 'Leave this round? Your progress is saved on this device. Resume it from the round list.';
}

// { round, status } saved for this round, or null.
function savedRound(m) {
  const state = loadStore().plays[m.id];
  const r = state && restoreRound(m, state);
  return r ? { round: r, status: state.status === 'finished' && isFinished(r) ? 'finished' : 'in_progress' } : null;
}

// A play that is restarted or cleared stays in this session's exports as "left before the end".
function abandon(playId) {
  played.forEach(e => {
    if (e.mode === 'historical_round' && e.round.playId === playId && e.status !== 'finished') {
      e.status = 'left_early';
      e.leftAt = new Date().toISOString();
      e.leftOn = localDate(new Date());
      e.round.saveSeq++;          // a changed record gets a new revision, so the two exports never tie
    }
  });
}

function clearSaved(m) {
  const data = loadStore();
  const state = data.plays[m.id];
  if (state) abandon(state.playId);
  delete data.plays[m.id];
  writeStore(data);
}

// ── Historical rounds: the list ─────────────────────────────────────────────

function showRounds() {
  round = null;
  mode = 'drill';
  $('rounds-error').hidden = !roundsFailed;
  $('round-list').replaceChildren(...manifests.map(roundCard));
  $('rounds-clear').hidden = !manifests.some(m => loadStore().plays[m.id]);
  $('rounds-clear-confirm').hidden = true;
  $('rounds-note').textContent = storeOk ? '' : 'This browser is not saving progress (private browsing?). Finish a round in one go.';
  showScreen('rounds');
}

function roundCard(m) {
  const { questions } = historicalQuestions(m);
  const tossups = questions.filter(q => q.role === 'TU').length;
  const leftOut = m.slots.filter(s => s.omitted).length;
  const saved = savedRound(m);
  const card = el('div', 'round-card');
  card.append(el('p', 'topic-name', `${m.year} · Round ${m.round}`),
    el('p', 'note', `${questions.length} questions: ${tossups} toss-ups, ${questions.length - tossups} bonuses · ` +
      `${leftOut} left out`));
  const confirm = el('div', 'confirm');
  confirm.hidden = true;
  const ask = (text, yes, action) => {
    confirm.replaceChildren(el('span', '', text), (() => {
      const row = el('div', 'row');
      row.append(tapButton(yes, 'btn', action), tapButton('Keep', 'btn', () => { confirm.hidden = true; }));
      return row;
    })());
    confirm.hidden = false;
  };
  const row = el('div', 'row');
  const title = `${m.year} Round ${m.round}`;
  if (!saved) {
    card.append(el('p', 'note status', 'Not started'));
    row.append(tapButton('Start', 'btn primary', () => startHistorical(m)));
  } else {
    const r = saved.round;
    if (saved.status === 'finished') {
      const split = splitScore(r);
      card.append(el('p', 'note status', `Finished ${r.completedOn || ''} · score ${tally(split.overall)}`));
      row.append(tapButton('Review', 'btn primary', () => openHistorical(m, r, 'finished')));
    } else {
      card.append(el('p', 'note status', `In progress: ${answeredCount(r)} of ${r.questions.length} answered`));
      row.append(tapButton('Resume', 'btn primary', () => openHistorical(m, r, 'in_progress')));
    }
    row.append(
      tapButton('Restart', 'btn', () => ask(`Start ${title} again from the beginning? Your saved answers for it ` +
        'will be cleared from this device.', 'Restart', () => { clearSaved(m); startHistorical(m); })),
      tapButton('Clear', 'btn', () => ask(`Clear ${title} from this device? Export it first if you want to keep it.`,
        'Clear', () => { clearSaved(m); showRounds(); })));
  }
  card.append(row, confirm);
  return card;
}

function startHistorical(m) {
  openHistorical(m, newHistoricalRound(m, newPlayId()), 'in_progress');
  saveRound();
}

// Play or review a round. The same play keeps one entry in this session's exports.
function openHistorical(m, r, status) {
  mode = 'historical';
  manifest = m;
  round = r;
  hEntry = played.find(e => e.mode === 'historical_round' && e.round.playId === r.playId);
  // The copy already in this session is replaced only if all of it was stored; otherwise it splits off and keeps its
  // own entry, so opening an older saved copy never erases answers from this session's exports.
  if (hEntry && hEntry.round !== r && hEntry.round.saveSeq !== hEntry.round.persistedSeq) {
    forkRound(hEntry.round, newPlayId());
    hEntry.round.saveStopped = true;
    hEntry = null;
  }
  if (hEntry) Object.assign(hEntry, { round: r, status });
  else {
    hEntry = { mode: 'historical_round', manifest: m, release: roundsRelease, round: r, status, leftAt: null };
    played.push(hEntry);
  }
  if (status === 'finished') { addFinished(); showHResults(); }
  else showQuestion();
}

function addFinished() {
  const known = finished.find(f => f.hist && f.round.playId === round.playId);
  if (known) known.round = round;
  else finished.push({ topicName: roundTitle(manifest), round, hist: { manifest, release: roundsRelease } });
}

function finishHistorical() {
  hEntry.status = 'finished';
  saveRound();
  addFinished();
  hFilter = 'all';
  showHResults();
}

// ── Historical rounds: scores and review ────────────────────────────────────

function showHResults() {
  const split = splitScore(round);
  const leftOut = manifest.slots.filter(s => s.omitted);
  $('h-title').textContent = `Historical round · ${roundTitle(manifest)}`;
  $('h-score').textContent = `Score ${tally(split.overall)}`;
  $('h-split').textContent = `Toss-ups ${tally(split.tossup)} · Bonuses ${tally(split.bonus)}`;
  $('h-status').textContent = `Finished ${round.completedOn || ''}`;
  $('h-left-out').textContent = leftOut.length
    ? `Left out in screening, not counted: ${leftOut.map(slotName).join(', ')}.` : '';
  $('h-note').textContent = '';
  $('h-text').hidden = true;
  showSaveProblem();
  showReview();
  showScreen('hresults');
}

function showReview() {
  $('h-show-all').setAttribute('aria-pressed', String(hFilter === 'all'));
  $('h-show-misses').setAttribute('aria-pressed', String(hFilter === 'misses'));
  const at = new Map(round.questions.map((q, i) => [q.id, i]));
  $('h-review').replaceChildren(...manifest.slots.map(slot => {
    if (slot.omitted) return hFilter === 'all' ? el('p', 'review gapline', `${slotName(slot)} · left out (problem found in screening)`) : null;
    const i = at.get(slot.id);
    if (hFilter === 'misses' && round.results[i].outcome === 'correct') return null;
    return reviewCard(i);
  }).filter(Boolean));
}

// One question in the review, with its optional marks and "Report a problem". Both are saved at once.
function reviewCard(i) {
  const q = round.questions[i];
  const result = round.results[i];
  const card = el('div', 'review');
  card.append(el('p', 'outcome', `${slotName(q)} · ${q.subject} · ${OUTCOME_LABEL[result.outcome]}`),
    el('p', '', q.question));
  if (q.options) {
    const list = el('ul', 'review-options');
    list.append(...Object.entries(q.options).map(([letter, text]) => el('li', '', `${letter}) ${text}`)));
    card.append(list);
  }
  if (result.choice) card.append(el('p', 'note', `Your answer: ${result.choice}) ${q.options[result.choice]}`));
  card.append(el('p', 'key', `Answer: ${q.answer}`));
  const marks = el('div', 'mark-grid');
  const issueBox = el('details', 'issue');
  const summary = el('summary');
  const issues = el('div', 'mark-grid');
  const refresh = () => {
    marks.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.textContent === result.mark)));
    const chosen = issueAt(round, i);
    issues.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.textContent === chosen)));
    summary.textContent = chosen ? `Problem reported: ${chosen}` : 'Report a problem with this question';
  };
  marks.append(...MARKS[result.outcome].map(mark =>
    tapButton(mark, 'mark-btn', () => { if (setMarkAt(round, i, mark)) { saveRound(); refresh(); } })));
  issues.append(...ISSUES.map(reason =>
    tapButton(reason, 'mark-btn', () => { if (setIssueAt(round, i, reason)) { saveRound(); refresh(); } })));
  issueBox.append(summary, el('p', 'note', 'For a problem with the question itself. Your score stays the same.'), issues);
  card.append(marks, issueBox, el('p', 'note', `ID ${q.id}`));
  refresh();
  return card;
}

// ── Subjects ────────────────────────────────────────────────────────────────

function showSubjects() {
  round = null;
  mode = 'drill';
  const groups = ['HS', 'MS'].map(level => {
    const list = subjects.filter(s => s.level === level);
    if (!list.length) return null;
    const box = el('div', 'stack');
    box.append(...list.map(s => {
      const button = el('button', 'topic');
      button.type = 'button';
      const total = s.questions.length;
      const rounds = s.topicCount === 1 ? '1 topic' : `${s.topicCount} topics`;
      button.append(el('span', 'topic-name', s.name), el('span', 'topic-left', `${rounds} · ${freshIn(s.questions)} of ${total} new`));
      button.addEventListener('click', () => {
        if (Date.now() < settledAt) return;
        subject = s;
        topics = s.topics;
        showTopics();
      });
      return button;
    }));
    const wrap = el('div');
    wrap.append(el('h2', 'level', LEVEL_NAME[level]), box);
    return wrap;
  }).filter(Boolean);
  $('subject-list').replaceChildren(...groups);
  // Every round kept this session, finished or left early, so a new learner on a shared device sees it and can clear it.
  $('subjects-session').append($('session'));
  showSession();
  showScreen('subjects');
}

// ── Topics ──────────────────────────────────────────────────────────────────

function showTopics() {
  round = null;
  mode = 'drill';
  $('topics-session').append($('session'));
  $('subject-label').textContent = `${LEVEL_NAME[subject.level]} · ${subject.name}`;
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
  const started = e => e.mode === 'historical_round' && answeredCount(e.round) > 0;
  // Exactly the rounds an export lists: every drill round, a historical round once ended (restart or clear), and one in
  // progress once something is answered. The panel must show whenever an export would hold anything.
  const left = played.filter(e => e.left || (e.mode === 'historical_round' && e.status === 'left_early')).length;
  const going = played.filter(e => started(e) && e.status === 'in_progress').length;
  $('session').hidden = count + left + going === 0;
  const points = finished.reduce((sum, f) => sum + score(f.round), 0);
  const total  = finished.reduce((sum, f) => sum + f.round.questions.length, 0);
  $('session-summary').textContent =
    `${count} finished round${count === 1 ? '' : 's'}, score ${points}/${total}.` +
    (going ? ` ${going} historical round${going === 1 ? '' : 's'} in progress.` : '') +
    (left ? ` ${left} round${left === 1 ? '' : 's'} left early (not scored, but kept in the coaching report and download).` : '');
  $('session-confirm').hidden = true;
  $('session-note').textContent = '';
  $('session-text').hidden = true;
}

// Forget everything, as a reload would, so the next learner starts fresh.
function newSession() {
  finished = [];
  played = [];
  session = newSessionInfo();
  manifest = null;
  hEntry = null;
  seen.clear();
  lastIds = [];
  target = 4;
  subject = null;
  topics = [];
  topic = null;
  clearResults();
  // The topic screen is hidden now but must not keep the last learner's subject, counts, target or session score.
  $('subject-label').textContent = '';
  $('topic-list').replaceChildren();
  showTarget();
  showSession();
  showHome();
}

// Remove the last learner's results from the page, not just hide them.
function clearResults() {
  ['r-review', 'r-ids', 'q-options', 'q-answer', 'mark-list', 'h-review'].forEach(id => $(id).replaceChildren());
  ['r-score', 'r-target', 'copy-note', 'session-note', 'q-count', 'q-text', 'q-id', 'q-check', 'issue-summary', 'repeat-text',
   'q-gap', 'q-role', 'h-title', 'h-score', 'h-split', 'h-status', 'h-left-out', 'h-note', 'q-save', 'h-save']
    .forEach(id => { $(id).textContent = ''; });
  ['copy-text', 'session-text', 'h-text'].forEach(id => { $(id).value = ''; $(id).hidden = true; });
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
  // A permanent ID from the start, so later rounds or exports never renumber it.
  round.roundId = `${session.id}-R${++session.roundCount}`;
  lastIds = questions.map(q => q.id);
  showQuestion();
}

// ── Question ────────────────────────────────────────────────────────────────

function showQuestion() {
  const q = currentQuestion(round);
  seen.add(q.id);

  const hist = mode === 'historical';
  $('q-count').textContent = hist
    ? `${manifest.year} Round ${manifest.round} · ${round.index + 1} of ${round.questions.length}`
    : `${subjectTag(subject)}: ${topic.name} · ${round.index + 1} of ${round.questions.length}`;
  const gaps = hist ? q.gapsBefore : [];
  $('q-gap').hidden = !gaps.length;
  $('q-gap').textContent = gaps.length
    ? `Left out (problem found in screening, not counted): ${gaps.map(slotName).join(', ')}` : '';
  $('q-role').hidden = !hist;
  $('q-role').textContent = hist
    ? `${slotName(q)} · ${q.subject}${q.tossupOmitted ? ' · its toss-up was left out' : ''}` : '';
  $('leave-text').textContent = leaveText();
  showSaveProblem();
  $('q-text').textContent = q.question;
  $('q-id').textContent = q.id;
  $('q-check').textContent = CHECK_LABEL[q.check] || '';
  $('q-check').hidden = !CHECK_LABEL[q.check];
  $('issue-box').open = false;
  $('leave-confirm').hidden = true;

  $('q-options').replaceChildren(...Object.entries(q.options || {}).map(([letter, text]) => {
    const button = el('button', 'option');
    button.type = 'button';
    button.dataset.letter = letter;
    button.append(el('span', 'letter', letter), el('span', '', text));
    button.addEventListener('click', () => {
      if (Date.now() >= settledAt && choose(round, letter)) { settle(); changed(); updateQuestion(); }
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
  const last = round.index === round.questions.length - 1;
  $('next').textContent = !last ? 'Next' : mode === 'historical' ? 'Finish round' : 'See results';

  showOptions(q, result);
  showKey(q, result, isShort, passed);
  showMarks(result);
  showIssues();
}

// "Report a problem": available once the answer shows. Never changes the score.
function showIssues() {
  const box = $('issue-box');
  box.hidden = !round.revealed;
  if (!round.revealed) return;
  const chosen = issueAt(round, round.index);
  if (!$('issue-list').children.length) {
    $('issue-list').replaceChildren(...ISSUES.map(reason => {
      const button = el('button', 'mark-btn', reason);
      button.type = 'button';
      button.addEventListener('click', () => {
        if (Date.now() >= settledAt && setIssue(round, reason)) { changed(); showIssues(); }
      });
      return button;
    }));
  }
  $('issue-list').querySelectorAll('button').forEach(button => {
    button.setAttribute('aria-pressed', String(button.textContent === chosen));
  });
  $('issue-summary').textContent = chosen ? `Problem reported: ${chosen}` : 'Report a problem with this question';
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
// Historical rounds have no marks during play: they are chosen in the review afterwards.
function showMarks(result) {
  const box = $('marks');
  box.hidden = !result || mode === 'historical';
  if (box.hidden) return;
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
    const issue = issueAt(round, round.questions.indexOf(q));
    if (issue) card.append(el('p', 'note', `Problem reported: ${issue}`));
    if (result.choice) card.append(el('p', 'note', `Your answer: ${result.choice}) ${q.options[result.choice]}`));
    card.append(el('p', 'key', `Answer: ${q.answer}`), el('p', 'note', `ID ${q.id}`));
    return card;
  }));

  $('r-ids').replaceChildren(...round.questions.map((q, i) =>
    el('li', '', [q.id, OUTCOME_LABEL[round.results[i].outcome], round.results[i].mark,
      issueAt(round, i) && `Problem: ${issueAt(round, i)}`].filter(Boolean).join(' · '))));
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

// Each copy or download counts up, so an importer keeps the latest export of a session instead of adding it twice.
const record = () => { session.exportSeq++; return sessionRecord(played, release, session); };

// Save the session record as a JSON file on this device. Only when the player taps the button.
function download(noteId) {
  const data = record();
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const link = el('a');
  link.href = URL.createObjectURL(blob);
  link.download = `nsb-session-${data.session_id}-${data.export_seq}.json`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 10000);
  copyTurn++;
  $(noteId).textContent = `Download started: ${link.download}`;
}

const roundText    = () => resultsText(topic.name, round, round.target, release, subjectTag(subject));
const sessionCount = () => `the session (${finished.length} round${finished.length === 1 ? '' : 's'})`;

// ── Buttons ─────────────────────────────────────────────────────────────────

// In a historical round every change is saved at once, so a reload or a closed tab loses nothing.
const changed = () => { if (mode === 'historical' && round) saveRound(); };

onTap('show-answer', () => { if (showAnswer(round)) { settle(); changed(); updateQuestion(); } });
onTap('pass',        () => { if (pass(round)) { settle(); changed(); updateQuestion(); } });
onTap('got-it',      () => { if (judge(round, true)) { changed(); updateQuestion(); } });
onTap('missed-it',   () => { if (judge(round, false)) { changed(); updateQuestion(); } });
onTap('next', () => {
  if (!next(round)) return;
  if (mode === 'historical') {
    if (isFinished(round)) finishHistorical();
    else { changed(); showQuestion(); }
    return;
  }
  if (isFinished(round)) {
    finished.push({ topicName: topic.name, subject: subjectTag(subject), round });
    played.push(entryFor(round, false));
    showResults();
  }
  else showQuestion();
});

onTap('leave',     () => { $('leave-text').textContent = leaveText(); $('leave-confirm').hidden = false; });
onTap('leave-no',  () => { $('leave-confirm').hidden = true; });
onTap('leave-yes', () => {
  if (mode === 'historical') {
    // A copy that stopped saving cannot be resumed, so leaving it ends it, as Restart or Clear would.
    if (round.saveStopped) abandon(round.playId);
    else changed();
    showRounds();
    return;
  }
  played.push(entryFor(round, true));
  showTopics();
});

onTap('another-round', startStandard);
onTap('harder-round', () => {
  const questions = harderRound(topic.questions, seen, countHard(round.questions));
  if (questions) startRound(questions, 'Harder');
});
onTap('another-topic', showTopics);
onTap('another-subject', showSubjects);
onTap('to-subjects', showSubjects);
onTap('repeat-play', () => startRound(replayRound(topic.questions, seen, lastIds), 'Another (with repeats)'));
onTap('repeat-topics', showTopics);
onTap('copy', () => copyText(roundText(), 'this round', 'copy-note', 'copy-text'));
onTap('copy-session', () =>
  copyText(sessionText(finished, release), sessionCount(), 'copy-note', 'copy-text'));
onTap('session-copy', () =>
  copyText(sessionText(finished, release), sessionCount(), 'session-note', 'session-text'));
onTap('coach', () => copyText(coachingText(record()), 'the coaching report', 'copy-note', 'copy-text'));
onTap('session-coach', () => copyText(coachingText(record()), 'the coaching report', 'session-note', 'session-text'));
onTap('download', () => download('copy-note'));
onTap('session-download', () => download('session-note'));
onTap('session-new',     () => { $('session-confirm').hidden = false; });
onTap('session-new-no',  () => { $('session-confirm').hidden = true; });
onTap('session-new-yes', newSession);

onTap('go-rounds', showRounds);
onTap('go-drills', showSubjects);
onTap('rounds-home', showHome);
onTap('subjects-home', showHome);
onTap('h-rounds', showRounds);
onTap('h-home', showHome);
onTap('h-show-all',    () => { hFilter = 'all'; showReview(); });
onTap('h-show-misses', () => { hFilter = 'misses'; showReview(); });
onTap('h-copy', () => copyText(historicalText(manifest, round, roundsRelease, hEntry.status), 'this round', 'h-note', 'h-text'));
onTap('h-coach', () => copyText(coachingText(record()), 'the coaching report', 'h-note', 'h-text'));
onTap('h-download', () => download('h-note'));
onTap('rounds-clear',     () => { $('rounds-clear-confirm').hidden = false; });
onTap('rounds-clear-no',  () => { $('rounds-clear-confirm').hidden = true; });
onTap('rounds-clear-yes', () => {
  Object.values(loadStore().plays).forEach(state => abandon(state.playId));
  writeStore({ plays: {} });
  showRounds();
});

$('target-down').addEventListener('click', () => { target = Math.max(1, target - 1); showTarget(); });
$('target-up').addEventListener('click', () => { target = Math.min(ROUND_SIZE, target + 1); showTarget(); });

const getJson = url => fetch(url).then(response => {
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
});

// The rounds load alongside the drills. If only the rounds fail, the drills still work.
const roundsLoaded = getJson('rounds.json')
  .then(data => { manifests = data.rounds; roundsRelease = data.release; })
  .catch(error => { console.error(error); roundsFailed = true; });

getJson('questions.json')
  .then(async data => {
    release = data.release;
    const space = data.topics.flatMap(t => t.questions);
    subjects = [{ id: 'hs-space', name: 'Space', level: 'HS', topics: data.topics, questions: space, topicCount: data.topics.length },
                ...(data.subjects || []).map(drillSubject)];
    await roundsLoaded;
    $('loading').hidden = true;
    showHome();
  })
  .catch(error => { console.error(error); $('loading').hidden = true; $('load-error').hidden = false; });
