/**
 * The per-turn Jev log and the "Jagged" evidence file, as pure functions over one recorded opponent step.
 *
 * Everything returned here is built field by field from an allowlist. Nothing is copied through from a stored event, so a field that is added to
 * the event log later (or a value of an unexpected type) can never reach the page or an evidence file by accident.
 *
 * Two rules shape the wording:
 *  - Only a step whose `source` is 'jev' carries a validated model answer. Forced and local steps are the game's own and are never described as
 *    Jev's, and no Jagged report can be made about them.
 *  - The model returns a choice with probabilities, not reasoning. What was not recorded is listed in `missing`; it is never filled in.
 */
import { bit, canonical, isContradiction, isSolved, candidateMasks, digits, label } from './sudoku.js';
import { POLICY_VERSION, PROFILES, rawCandidates } from './sudoku-ai.js';
import { questionsFor } from './jev-request.js';
import { entropy } from './analytics.js';
export const LOG_VERSION = 'jev-log-1.0.0';
export const EVIDENCE_FORMAT = 'jevplay-jagged-report', EVIDENCE_VERSION = 1, EVIDENCE_LABEL = 'Jagged';
export const REASON_MAX = 500, REASON_MIN = 5;
export const ABOUT = 'Jev chose a weaker next step';
// ---------------------------------------------------------------------------------------- typed readers: a wrong type reads as missing
const finite = v => typeof v === 'number' && Number.isFinite(v) ? v : null;
const unit = v => typeof v === 'number' && v >= 0 && v <= 1 ? v : null;
const count = v => Number.isSafeInteger(v) && v >= 0 ? v : null;
const whole = (v, low, high) => Number.isInteger(v) && v >= low && v <= high ? v : null;
const word = (v, pattern) => typeof v === 'string' && pattern.test(v) ? v : null;
const oneOf = (v, list) => list.includes(v) ? v : null;
const flag = v => v === true || v === 1 ? true : v === false || v === 0 ? false : null;
const CODE = /^[a-z0-9_]{1,48}$/, VERSION = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/, HASH = /^[a-f0-9]{64}$/, STEP = /^(place|eliminate|assume):(\d\d):([1-9])$/;
const SOURCES = { jev: 'jev', forced: 'forced', heuristic: 'local', heuristic_fallback: 'fallback' };
export const TECHNIQUES = Object.freeze([...new Set([...Object.values(PROFILES).flatMap(p => p.techniques), 'assumption', 'backtrack'])]);
/** A step id ('place:05:3', 'backtrack') as a described step. Ids come from the game's own candidate generator; anything else reads as null. */
export function describeStep(id) {
  if (id === 'backtrack') return { id, kind: 'backtrack', cell: null, digit: null, row: null, column: null };
  const m = STEP.exec(typeof id === 'string' ? id : ''), cell = m ? Number(m[2]) : 81; if (cell > 80) return null;
  return { id: m[0], kind: m[1], cell, digit: Number(m[3]), row: Math.floor(cell / 9) + 1, column: cell % 9 + 1 };
}
export const stepText = s => !s ? 'Not recorded' : s.kind === 'backtrack' ? 'Undo the last guess' : `${{ place: 'Place', eliminate: 'Rule out', assume: 'Guess' }[s.kind]} ${s.digit} at row ${s.row}, column ${s.column}`;
/** Who decided the step that was played. `reason` is the recorded cause of a fallback. */
export function decidedBy(source, reason) {
  const code = SOURCES[source] ?? 'unknown';
  if (code === 'jev') return { code, jev: true, text: 'A validated Jev answer was used.' };
  if (code === 'forced') return { code, jev: false, text: 'Only one step was available, so the game played it without asking Jev.' };
  if (code === 'local') return { code, jev: false, text: 'The local rules chose. Jev is not configured for this match.' };
  if (code === 'fallback') return { code, jev: false, text: reason === 'provider_quota_limit' ? 'The call budget was spent, so the local rules chose.' : reason === null ? 'Jev had already dropped out of this match, so the local rules chose. Jev was not asked for this step.' : 'Jev gave no usable answer, so the local rules chose.' };
  return { code, jev: false, text: 'The record does not say who decided this step.' };
}
/**
 * One row of the log. `f` is the flat projection that both the SQL in server/reporting.js and fieldsOf() below produce, so a row read from the
 * database and one derived from an event are the same.
 */
export function turnRow(f) {
  const reason = word(f.reason, CODE), by = decidedBy(f.source, reason), actual = describeStep(f.actionId), proposal = by.jev ? describeStep(f.choice) : null;
  const agrees = proposal && actual ? proposal.id === actual.id : null, attempts = count(f.attempts);
  return { turn: count(f.turn), seq: count(f.seq), atMs: finite(f.atMs), source: by.code, sourceText: by.text, isJev: by.jev, errorCode: by.code === 'fallback' ? reason : null,
    actual, proposal, agrees, overridden: agrees === false, technique: oneOf(f.technique, TECHNIQUES),
    confidence: by.jev ? unit(f.confidence) : null, probability: by.jev ? unit(f.probability) : null, margin: by.jev && unit(f.margin) !== null ? Number(f.margin.toFixed(6)) : null,
    candidates: count(f.candidates), rawCandidates: count(f.rawCandidates), latencyMs: finite(f.latencyMs), attempts, retries: attempts === null ? null : Math.max(0, attempts - 1),
    preprocessingMs: finite(f.preprocessingMs), pacingWaitMs: finite(f.pacingWaitMs), inputTokens: by.jev ? count(f.inputTokens) : null, outputTokens: by.jev ? count(f.outputTokens) : null,
    // Whether the step agrees with the finished grid. Null when neither side finished it, or when the step only undid a guess.
    fits: actual?.kind === 'backtrack' ? null : flag(f.fits), openGuesses: count(f.openGuesses), contradiction: flag(f.contradiction), previewPlacements: count(f.previewPlacements), bestPreviewPlacements: count(f.bestPreviewPlacements) };
}
const topTwo = p => { const v = Object.values(p ?? {}).filter(x => unit(x) !== null).sort((a, b) => b - a); return v.length > 1 ? v[0] - v[1] : null; };
export function fieldsOf(event, extra = {}) {
  const d = event?.decision ?? {}, a = event?.action ?? {}, best = (Array.isArray(d.candidateEvidence) ? d.candidateEvidence : []).map(c => c?.features?.previewPlacements).filter(Number.isFinite);
  return { seq: event?.sequence, atMs: event?.ms, source: d.source, reason: d.reason, actionId: a.id, choice: d.providerChoice, technique: a.proof?.technique, confidence: d.confidence, probability: d.probabilities?.[a.id], margin: topTwo(d.probabilities),
    candidates: d.candidateCount, rawCandidates: d.rawCandidateCount, latencyMs: d.latencyMs, attempts: d.attempts, preprocessingMs: d.preprocessingMs, pacingWaitMs: d.pacingWaitMs, inputTokens: d.inputTokens, outputTokens: d.outputTokens,
    contradiction: a.features?.previewContradiction, previewPlacements: a.features?.previewPlacements, bestPreviewPlacements: best.length ? Math.max(...best) : null, ...extra };
}
// ------------------------------------------------------------------------------------------------------------------ decision-time position
/** The opponent's board after its own earlier steps. The steps were validated when they were recorded, so they are applied, not re-derived. */
export function boardBefore(givens, steps) {
  const b = { values: [...givens], eliminated: Array(81).fill(0), branches: [] };
  for (const s of steps) applyStep(b, s);
  return b;
}
function applyStep(b, s) {
  if (s.kind === 'backtrack') { const g = b.branches.pop(); if (!g) throw new Error('no_guess_to_undo'); b.values = g.values; b.eliminated = g.eliminated; b.eliminated[g.cell] |= bit(g.digit); }
  else if (s.kind === 'eliminate') b.eliminated[s.cell] |= bit(s.digit);
  else { if (s.kind === 'assume') b.branches.push({ values: [...b.values], eliminated: [...b.eliminated], cell: s.cell, digit: s.digit }); b.values[s.cell] = s.digit; }
}
/** Which later step undid the guess this step made or was built on, by move number; null when it stood until the end. */
export function undoneAt(steps, index) {
  const open = []; let enclosing = null;
  for (let i = 0; i < steps.length; i++) {
    if (steps[i].kind === 'assume') open.push(i);
    if (steps[i].kind === 'backtrack') { const closed = open.pop(); if (enclosing?.has(closed)) return i + 1; }
    if (i === index) enclosing = new Set(open);
  }
  return null;
}
const sha256 = async value => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical(value))))].map(x => x.toString(16).padStart(2, '0')).join('');
const rowsOf = values => Array.from({ length: 9 }, (_, r) => values.slice(r * 9, r * 9 + 9).map(v => v || '.').join(''));
export const LEGEND = 'Nine rows of nine. A dot is an empty square. Pencil marks list the digits still open in each empty square.';
/** A recorded candidate rebuilt from known fields only. Null when anything is missing or out of range. */
function candidateOf(c) {
  const step = describeStep(c?.id), technique = oneOf(c?.proof?.technique, TECHNIQUES), f = c?.features; if (!step || !technique || c.kind !== step.kind || !f) return null;
  const features = {}; for (const k of ['remainingCandidates', 'affectedPeers', 'previewPlacements', 'previewEliminations', 'previewSteps']) { features[k] = count(f[k]); if (features[k] === null) return null; }
  features.previewContradiction = typeof f.previewContradiction === 'boolean' ? f.previewContradiction : null; if (features.previewContradiction === null) return null;
  if (step.kind === 'backtrack') return { id: step.id, kind: step.kind, proof: { technique }, features };
  const cells = Array.isArray(c.proof.cells) ? c.proof.cells.map(x => whole(x, 0, 80)) : [null], at = c.proof.unit === null ? null : whole(c.proof.unit, 0, 26);
  if (cells.includes(null) || cells.length > 9 || at === null && c.proof.unit !== null) return null;
  return { id: step.id, kind: step.kind, cell: step.cell, digit: step.digit, proof: { technique, cells, unit: at }, features };
}
const unitName = u => u === null || u === undefined ? null : `${['row', 'column', 'box'][Math.floor(u / 9)]} ${u % 9 + 1}`;
/**
 * Provider calls per decision. A call row is not linked to its decision when it is stored, so the rows are dealt out in order and used only while
 * every count, retry number, offered-step count, token count, time and outcome agrees with the decisions. An answer that was prepared but never
 * played leaves rows of its own, so at the first disagreement the decision before it is dropped too and nothing after it is claimed.
 */
export function linkCalls(decisions, calls) {
  const linked = new Map(); let next = 0, previous = null;
  for (const d of decisions) {
    const n = count(d.attempts), own = n === null ? [] : calls.slice(next, next + n), last = own.at(-1);
    const agrees = n !== null && own.length === n && own.every((c, i) => c.retry === i && c.candidates === d.candidates) && own.reduce((sum, c) => sum + (finite(c.latencyMs) ?? 0), 0) <= (finite(d.latencyMs) ?? 0) + 1
      && (!n || (d.source === 'jev' ? last.outcome === 'ok' && (last.inputTokens ?? null) === (d.inputTokens ?? null) && (last.outputTokens ?? null) === (d.outputTokens ?? null) : last.outcome !== 'ok'));
    if (!agrees) { if (previous !== null) linked.delete(previous); break; }
    linked.set(d.seq, own); next += n; if (n) previous = d.seq;
  }
  return linked;
}
/**
 * The full record of one opponent step. `steps` are all of the opponent's steps in order ({kind, cell, digit}), `index` is this one, `solution`
 * the finished grid or null, `calls` its provider calls or null when they could not be told apart.
 */
export async function decisionDetail({ event, givens, config, steps, index, solution = null, calls = null, result = null, heldUntil = null }) {
  const d = event?.decision ?? {}, a = event?.action ?? {}, missing = [], lacks = (field, why) => missing.push({ field, why });
  const truth = solution && Number.isInteger(a.cell) ? a.kind === 'eliminate' ? solution[a.cell] !== a.digit : solution[a.cell] === a.digit : null;
  const openGuesses = steps.slice(0, index).reduce((n, s) => n + (s.kind === 'assume' ? 1 : s.kind === 'backtrack' ? -1 : 0), 0);
  const row = turnRow(fieldsOf(event, { turn: index + 1, fits: truth, openGuesses }));
  let board = null; try { board = boardBefore(givens, steps.slice(0, index)); } catch { board = null; }
  const verified = !!board && typeof d.stateHash === 'string' && d.stateHash === await sha256(board);
  let position = null, after = null, legal = [];
  if (verified) {
    position = { givens: rowsOf(givens), rows: rowsOf(board.values), pencilMarks: Object.fromEntries(candidateMasks(board.values, board.eliminated).flatMap((m, i) => m ? [[label(i), digits(m)]] : [])), legend: LEGEND,
      filled: board.values.filter(Boolean).length, empty: board.values.filter(v => !v).length, openGuesses: board.branches.map(g => ({ row: Math.floor(g.cell / 9) + 1, column: g.cell % 9 + 1, digit: g.digit })), boardRevision: count(d.boardRevision), hash: d.stateHash, verified: true };
    if (row.actual) {
      const next = { values: [...board.values], eliminated: [...board.eliminated], branches: [...board.branches] }; applyStep(next, row.actual);
      after = { rows: rowsOf(next.values), filled: next.values.filter(Boolean).length, openGuesses: next.branches.length, solved: isSolved(next.values, givens), contradiction: isContradiction(next.values, next.eliminated) };
    }
  } else lacks('position', 'The position before this step could not be rebuilt and matched to its recorded fingerprint.');
  const stored = Array.isArray(d.candidateEvidence) ? d.candidateEvidence : [], safe = stored.map(candidateOf), complete = stored.length > 0 && !safe.includes(null);
  if (!stored.length) lacks('candidates', 'The offered steps were not recorded.');
  const matching = complete && typeof d.candidateSetHash === 'string' && d.candidateSetHash === await sha256(safe);
  if (stored.length && !matching) lacks('candidates', 'The offered steps do not match their recorded fingerprint, so they may be incomplete.');
  const probabilities = row.isJev && d.probabilities && typeof d.probabilities === 'object' ? d.probabilities : null;
  const candidates = safe.filter(Boolean).map((c, i) => ({ order: i + 1, step: describeStep(c.id), technique: c.proof.technique, because: { cells: (c.proof.cells ?? []).map(label), unit: unitName(c.proof.unit) },
    openDigits: c.features.remainingCandidates, affectedSquares: c.features.affectedPeers, previewPlacements: c.features.previewPlacements, previewSteps: c.features.previewSteps, previewContradiction: c.features.previewContradiction,
    probability: probabilities ? unit(probabilities[c.id]) : null, played: c.id === row.actual?.id, proposed: c.id === row.proposal?.id }));
  const samePolicy = config.policyVersion === POLICY_VERSION && !!PROFILES[config.difficulty];
  if (verified) {
    const offered = candidates.map(c => c.step), seen = new Set(offered.map(s => s.id));
    legal = [...offered, ...(samePolicy ? rawCandidates(board, config.difficulty).map(c => describeStep(c.id)).filter(s => s && !seen.has(s.id)) : [])];
  }
  let question = null;
  if (row.isJev) {
    if (matching && samePolicy) { const q = questionsFor(safe).next_action; question = { id: 'next_action', type: q.type, instructions: q.instructions, criteria: q.criteria }; }
    else lacks('question', samePolicy ? 'The question is built from the offered steps, which could not be confirmed.' : 'This decision was made under another policy version, so its exact question cannot be rebuilt here.');
    if (!row.proposal) lacks('choice', 'Jev’s own choice was not recorded separately from the step that was played.');
    if (row.confidence === null) lacks('confidence', 'No confidence was recorded with this answer.');
    if (!probabilities) lacks('probabilities', 'No probabilities were recorded with this answer.');
  }
  if (row.source === 'unknown') lacks('source', 'The record does not say who decided this step.');
  if (row.source === 'fallback' && row.attempts) lacks('answer', 'Jev’s unusable answer was not kept, only the reason it could not be used.');
  if (row.latencyMs === null) lacks('latency', 'No decision time was recorded.');
  if (row.attempts === null) lacks('attempts', 'The number of calls was not recorded.'); else if (row.attempts > 0 && !calls) lacks('calls', 'The calls of this match could not be matched to single steps with certainty, so only their number is shown.');
  if (row.fits === null && row.actual && row.actual.kind !== 'backtrack') lacks('fits', 'Neither side finished the grid, so it is not known whether this digit was right.');
  const override = row.overridden ? probabilities && probabilities[row.actual.id] === probabilities[row.proposal.id] ? { code: 'tie_order', text: 'Both steps had the same top probability, so the game used its fixed order instead of Jev’s pick.' } : { code: 'unknown', text: 'The record does not show why another step was played.' } : null;
  const undone = undoneAt(steps, index);
  const detail = { logVersion: LOG_VERSION, ...row, boardRevision: count(d.boardRevision),
    model: { requested: word(config.model, VERSION), used: row.isJev ? word(d.model, VERSION) : null, policyVersion: word(config.policyVersion, VERSION), engineVersion: word(config.engine, VERSION), difficulty: oneOf(config.difficulty, Object.keys(PROFILES)) },
    position, after, override, candidates, prunedCandidates: count(d.prunedCount), question,
    answer: row.isJev ? { choice: row.proposal, confidence: row.confidence, playedProbability: row.probability, margin: row.margin, entropyBits: probabilities ? finite(entropy(probabilities)) : null } : null,
    outcome: { fits: row.fits, builtOnGuesses: row.openGuesses, undoneAtMove: undone, laterUndone: undone !== null },
    timing: { decisionMs: row.latencyMs, preprocessingMs: row.preprocessingMs, pacingWaitMs: row.pacingWaitMs, pacingMs: finite(config.pacingMs), previewSteps: count(d.previewSteps) },
    calls: row.attempts === 0 ? [] : calls?.map(c => ({ attempt: whole(c.retry, 0, 9) + 1, status: whole(c.status, 100, 599), outcome: word(c.outcome, CODE), latencyMs: finite(c.latencyMs), inputTokens: count(c.inputTokens), outputTokens: count(c.outputTokens) })) ?? null,
    match: result ? { outcome: oneOf(result.outcome, ['win', 'loss', 'draw', 'void']), playerSolved: flag(result.playerSolved), opponentSolved: flag(result.opponentSolved) } : null,
    legalSteps: legal, missing, reasoning: 'Jev returns a choice with probabilities only. No reasoning is returned or recorded, so none is shown.' };
  return { ...detail, flag: flagRules(detail, matching, heldUntil) };
}
/** Whether this step can be reported as Jagged. */
function flagRules(t, matching, heldUntil) {
  const no = (why, until = null) => ({ allowed: false, why, heldUntil: until });
  if (!t.isJev) return no('Jev did not decide this step, so it cannot be reported as a Jev decision.');
  if (!t.position || !matching || !t.proposal || !t.actual) return no('The recorded position or answer is incomplete, so the evidence would not stand on its own.');
  if (heldUntil !== null) return no('This is today’s daily puzzle, and others are still solving it. The evidence file opens when the UTC day is over.', heldUntil);
  return { allowed: true, why: t.override ? 'The game played another step here. A report is about Jev’s own choice, not the step that was played.' : null, heldUntil: null };
}
// ---------------------------------------------------------------------------------------------------------------------------- evidence file
/**
 * A player's own words, made safe to hand to someone outside the game: control characters removed, length capped, and anything that looks like
 * an address, link, mention, long number or token replaced. `names` are the player's own stored names, which are removed too.
 */
export function cleanReason(input, names = []) {
  let text = String(input ?? '').normalize('NFKC').replace(/[\p{Cc}\p{Cf}\p{Co}]+/gu, ' ').replace(/\s+/g, ' ').trim(), removed = 0;
  const swap = (pattern, label) => { text = text.replace(pattern, () => { removed++; return `[${label} removed]`; }); };
  swap(/\b(?:https?|discord|ftp):\/\/\S+|\b(?:www\.|discord\.gg\/|discord\.com\/)\S+/gi, 'link');
  swap(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, 'address'); swap(/<[@#][!&]?\d+>|(?<!\w)@[\w.]{2,32}/g, 'name');
  for (const name of names) if (typeof name === 'string' && name.trim().length > 1) swap(new RegExp(`(?<![\\p{L}\\p{N}])${name.normalize('NFKC').trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'giu'), 'name');
  swap(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, 'id'); swap(/\b(?=[\w-]*\d)[\w-]{20,}\b|\b[\w-]{32,}\b/g, 'token'); swap(/\+?\d(?:[ .()-]?\d){6,}/g, 'number');
  return {text: text.slice(0, REASON_MAX).trim(), removed};
}
const refuse = (code, message, status = 422) => { throw Object.assign(new Error(message), { code, status }); };
/** The Jagged evidence document for one step. Throws a 409/422 error when the report would not be about a Jev decision or would not hold up. */
export function jaggedEvidence(detail, { expected, reason, names = [], generatedAt }) {
  if (!detail.flag.allowed) refuse(detail.flag.heldUntil === null ? 'not_reportable' : 'daily_puzzle_still_open', detail.flag.why, 409);
  const step = detail.legalSteps.find(s => s?.id === expected);
  if (!step) refuse('expected_step_not_available', 'Pick a step that was available in this position.');
  if (step.id === detail.proposal.id) refuse('expected_step_is_jev_choice', 'That is the step Jev chose. Pick the step you expected instead.');
  const words = cleanReason(reason, names); if (words.text.length < REASON_MIN) refuse('reason_required', 'Say in a few words why your step is better.');
  const plain = s => ({ id: s.id, kind: s.kind, row: s.row, column: s.column, digit: s.digit });
  return { format: EVIDENCE_FORMAT, formatVersion: EVIDENCE_VERSION, label: EVIDENCE_LABEL, game: 'Typedoku (Sudoku)', generatedAt: new Date(generatedAt).toISOString(),
    report: { about: 'choice', aboutText: ABOUT, jevAnswer: plain(detail.proposal), expectedMove: { ...plain(step), wasOfferedToJev: detail.candidates.some(c => c.step.id === step.id) }, reason: words.text, reasonIsPlayersOwnWords: true, removedFromReason: words.removed },
    model: { ...detail.model },
    turn: { number: detail.turn, elapsedMs: detail.atMs, boardRevision: detail.boardRevision },
    position: { givens: [...detail.position.givens], rows: [...detail.position.rows], pencilMarks: detail.position.pencilMarks, openGuesses: detail.position.openGuesses, legend: detail.position.legend, filledSquares: detail.position.filled, fingerprint: detail.position.hash, matchesRecord: true },
    asked: detail.question,
    candidates: detail.candidates.map(c => ({ order: c.order, ...plain(c.step), technique: c.technique, because: c.because, openDigits: c.openDigits, affectedSquares: c.affectedSquares, previewPlacements: c.previewPlacements, previewSteps: c.previewSteps, previewContradiction: c.previewContradiction, jevProbability: c.probability })),
    candidatesNotOffered: detail.prunedCandidates,
    jevAnswer: { choice: plain(detail.proposal), confidence: detail.confidence, topTwoMargin: detail.margin, entropyBits: detail.answer.entropyBits },
    played: { ...plain(detail.actual), sameAsJevChoice: detail.agrees, decidedBy: detail.override ? { code: detail.override.code, text: detail.override.text } : { code: 'jev_choice', text: 'The game played Jev’s choice.' } },
    outcome: { fitsFinishedGrid: detail.outcome.fits, builtOnOpenGuesses: detail.outcome.builtOnGuesses, laterUndone: detail.outcome.laterUndone, undoneAtMove: detail.outcome.undoneAtMove },
    timing: { decisionMs: detail.timing.decisionMs, preparationMs: detail.timing.preprocessingMs, attempts: detail.attempts, calls: detail.calls },
    missing: detail.missing.map(m => ({ field: m.field, why: m.why })),
    notes: [detail.reasoning, 'The finished grid is not included.', 'No player, match, server or channel identifier is included.', 'Made by a player on request. It has not been sent anywhere.'] };
}
