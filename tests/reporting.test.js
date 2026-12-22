import test from 'node:test';
import assert from 'node:assert/strict';
import { environment, client, insertMatch, publishChallenge } from './helpers.js';
import { issueSession } from '../server/security.js';
import { JevAdapter } from '../server/jev.js';
import { createMatchState } from '../public/shared/match.js';
import { parseGivens } from '../public/shared/sudoku.js';
import { getJevCandidates } from '../public/shared/sudoku-ai.js';
import { boardBefore, fieldsOf, linkCalls, turnRow } from '../public/shared/jevlog.js';
const ANA = '111111111111111111', BEN = '222222222222222222', GUILD = '333333333333333333', CHANNEL = '444444444444444444', OTHER = '555555555555555555';
const SOLVED = '534678912672195348198342567859761423426853791713924856961537284287419635345286179';
/** A client signed in as `id`, with a verified Discord launch context when `place` is given. */
async function player(env, id, name, place = null) {
  await env.DB.prepare('INSERT OR IGNORE INTO users VALUES(?,?,?,?,?)').bind(id, name, null, env.NOW(), env.NOW()).run();
  const issued = await issueSession(env, { userId: id, context: place && { guildId: place[0], channelId: place[1], userId: id, establishedAt: env.NOW(), expiresAt: env.NOW() + 3600000 } });
  const c = await client(env, { session: false }); c.jar.cookie = `jev_session=${issued.raw}`; await c.me(); return Object.assign(c, { row: issued.row });
}
/** A finished match with its stored result and no event log, for counting and naming. */
async function result(env, { owner = 'guest-hash', user = null, name = '', place = [null, null], challenge = null, eligible = 1, winner = 'human', humanMs = 90500, jevMs = null, difficulty = 'normal', eligibility = eligible ? 'ranked' : 'practice', reason = null, at = env.NOW(), started = at - 600000, durationMs = 600000 }) {
  if (user) await env.DB.prepare('INSERT OR IGNORE INTO users VALUES(?,?,?,?,?)').bind(user, name, null, at, at).run();
  const id = crypto.randomUUID(), state = { ...createMatchState(SOLVED.replace(/^.{3}/, '000'), { difficulty }), phase: 'finished' };
  await env.DB.prepare("INSERT INTO matches(id,owner_hash,user_id,challenge_id,guild_id,channel_id,official,create_key,initial_json,state_json,status,revision,head_hash,chain_head,created_at,started_at,last_seen_at) VALUES(?,?,?,?,?,?,?,?,'{}',?,'finished',0,'h','c',?,?,?)")
    .bind(id, owner, user, challenge, place[0], place[1], challenge ? 1 : 0, `k-${id}`, JSON.stringify(state), started, started, at).run();
  const summary = { dimensions: { difficulty, mode: eligible ? 'ranked' : 'practice' }, game: { eligibility, ineligibleReason: reason, initialClues: 78, initialEmpty: 3, durationMs }, human: { acceptedActions: 4 } };
  await env.DB.prepare('INSERT INTO results VALUES(?,?,?,?,?,?,?,?,?)').bind(id, eligible, winner, humanMs, humanMs === null ? null : Math.floor(humanMs / 1000), jevMs, JSON.stringify(summary), 'replay-hash', at).run();
  return id;
}
test('the public leaderboard names players but never returns a match or Discord id', async () => {
  const env = environment(), challenge = await publishChallenge(env), ana = await player(env, ANA, 'Ana Ranked', [GUILD, CHANNEL]);
  const ids = [await result(env, { user: ANA, name: 'Ana Ranked', challenge, place: [GUILD, CHANNEL] }), await result(env, { user: BEN, name: 'Ben Peer', challenge, place: [GUILD, CHANNEL], humanMs: 70000 })];
  for (const scope of ['world', 'server', 'channel']) {
    const { status, body } = await ana.json(`/api/leaderboard?scope=${scope}`); assert.equal(status, 200);
    assert.deepEqual(body.entries, [{ rank: 1, display_name: 'Ben Peer', seconds: 70, winner: 'human', you: false }, { rank: 2, display_name: 'Ana Ranked', seconds: 90, winner: 'human', you: true }]);
    for (const secret of [...ids, ANA, BEN, GUILD, CHANNEL]) assert.ok(!JSON.stringify(body).includes(secret), `${scope} holds ${secret}`);
  }
  const anyone = await (await client(env)).json('/api/leaderboard'); assert.ok(anyone.body.entries.every(e => e.you === false));
});
// ------------------------------------------------------------------------------------------------------------------------------- the Jev log
const GUESSING = '900010007070003091315207000000420063000005000061730400100670030052301906630900010', TIE = 3, RETRY = 5;
/** A provider that prefers the first offered step, ties on one call, needs a retry on another, and always sends extra text that must never surface. */
const provider = () => { let n = 0; return async (url, options) => {
  const ids = Object.keys(JSON.parse(options.body).questions.next_action.criteria), call = ++n; if (call === RETRY) return new Response('PRIVATE-NOTE', { status: 503 });
  const tie = call === TIE && ids.length > 1, p = Object.fromEntries(ids.map((id, i) => [id, tie ? i < 2 ? .5 : 0 : ids.length === 1 ? 1 : i === 0 ? .7 : i === 1 ? .3 : 0]));
  return Response.json({ model: 'jev-1.13.0', reasoning: 'PRIVATE-NOTE', answers: { next_action: { type: 'choice', choice: tie ? ids[1] : ids[0], confidence: tie ? .3 : .8, probabilities: p, why: 'PRIVATE-NOTE' } }, usage: { input_tokens: 100 + call, output_tokens: 10 } });
}; };
async function start(env, c, session, options) { const id = await insertMatch(env, session, { pacingMs: 1000, ...options }); assert.equal((await c.start(id)).status, 200); await c.ctx.settle(); return id; }
async function run(env, c, id, steps = Infinity) { for (let i = 0, done = 0; i < 600 && done < steps; i++) { env.clock.advance(1000); const s = (await c.poll(id)).body; await c.ctx.settle(); done = s.jev.revision; if (s.jev.finishMs !== null) break; } }
const giveUp = async (c, id) => assert.equal((await c.act(id, 0, { kind: 'forfeit' })).status, 200);
const rowsFrom = async (env, sql, ...args) => (await env.DB.prepare(sql).bind(...args).all()).results;
/** One guest's finished match against Jev, with guesses, a tie and a retry. Built once, read by several tests. */
let shared; const played = () => shared ??= (async () => {
  const env = environment({ TYPESAFE_API_KEY: 'test-key', FETCH: provider() }), c = await client(env), session = (await rowsFrom(env, 'SELECT * FROM sessions'))[0];
  const id = await start(env, c, session, { givens: GUESSING, difficulty: 'jev' }); await run(env, c, id); await giveUp(c, id);
  return { env, c, id, session, log: async (q = '') => (await c.json(`/api/reports/log?match=${id}${q}`)).body, turn: async seq => (await c.json(`/api/reports/log/${id}/${seq}`)).body };
})();
test('the log lists every opponent step in order, with what Jev chose, what was played and how it held up', async () => {
  const m = await played(), first = await m.log(), all = [...first.turns]; for (let next = first.nextCursor; next;) { const page = await m.log(`&cursor=${next}`); all.push(...page.turns); next = page.nextCursor; }
  const events = (await rowsFrom(m.env, "SELECT event_json FROM match_events WHERE match_id=? AND json_extract(event_json,'$.type')='jev' ORDER BY sequence", m.id)).map(r => JSON.parse(r.event_json));
  assert.equal(first.total, events.length); assert.deepEqual(all.map(t => t.turn), events.map((_, i) => i + 1)); assert.deepEqual(all.map(t => t.actual.id), events.map(e => e.action.id));
  const state = JSON.parse((await rowsFrom(m.env, 'SELECT state_json FROM matches WHERE id=?', m.id))[0].state_json), grid = state.jev.values; assert.ok(state.jev.finishMs !== null, 'the opponent finished, so the grid is known');
  for (const [i, t] of all.entries()) {
    const { match, finishedAt, ...row } = t; assert.equal(match, m.id); const e = events[i], a = e.action, fits = a.kind === 'backtrack' ? null : a.kind === 'eliminate' ? grid[a.cell] !== a.digit : grid[a.cell] === a.digit;
    // The SQL row and the row derived from the event itself agree on everything.
    assert.deepEqual(row, turnRow(fieldsOf(e, { turn: i + 1, fits, openGuesses: row.openGuesses }))); assert.equal(row.isJev, e.decision.source === 'jev');
  }
  const ties = (await m.log('&issue=override')).turns; assert.equal(ties.length, 1); assert.notEqual(ties[0].proposal.id, ties[0].actual.id);
  assert.equal((await m.log('&issue=retry')).turns.length, 1); assert.equal((await m.log('&source=local')).total, 0);
  const guesses = (await m.log('&issue=guess')).turns, wrong = (await m.log('&issue=wrong_guess')).turns; assert.ok(guesses.length >= 2 && wrong.length >= 1); assert.ok(wrong.every(t => t.actual.kind === 'assume' && t.fits === false && t.isJev));
  assert.ok(all.some(t => t.fits === false && t.actual.kind !== 'assume' && t.openGuesses > 0), 'deductions made after a wrong guess are marked as built on it');
});
test('one step shows the exact position, the offered steps, the question as it was sent and the calls behind it', async () => {
  const m = await played(), log = (await m.log()).turns, t = await m.turn(log[7].seq); assert.equal(t.isJev, true); assert.equal(t.position.verified, true); assert.deepEqual(t.missing, []);
  const e = JSON.parse((await rowsFrom(m.env, 'SELECT event_json FROM match_events WHERE match_id=? AND sequence=?', m.id, log[7].seq))[0].event_json);
  assert.deepEqual(t.candidates.map(c => c.step.id), e.decision.candidateEvidence.map(c => c.id)); assert.deepEqual(t.candidates.map(c => c.probability), t.candidates.map(c => e.decision.probabilities[c.step.id]));
  assert.equal(t.position.rows.join('').replace(/\./g, '').length, t.position.filled); assert.equal(t.after.filled, t.position.filled + (t.actual.kind === 'place' ? 1 : 0));
  assert.deepEqual(t.calls, [{ attempt: 1, status: 200, outcome: 'ok', latencyMs: t.calls[0].latencyMs, inputTokens: e.decision.inputTokens, outputTokens: 10 }]); assert.equal(t.model.used, 'jev-1.13.0');
  // The rebuilt question is the one a provider call for this board really carries.
  const calls = [], env = environment({ TYPESAFE_API_KEY: 'k' }), adapter = new JevAdapter({ jevKey: 'k', jevModel: 'jev-1.13.0', jevEndpoint: 'x', timeoutMs: 1000 }, { fetchImpl: async (u, o) => { calls.push(JSON.parse(o.body)); return provider()(u, o); } });
  const givens = parseGivens(GUESSING), steps = (await rowsFrom(m.env, "SELECT json_extract(event_json,'$.action') AS a FROM match_events WHERE match_id=? AND json_extract(event_json,'$.type')='jev' AND sequence<? ORDER BY sequence", m.id, log[7].seq)).map(r => JSON.parse(r.a)), board = { ...boardBefore(givens, steps), revision: 7 };
  await adapter.choose({ board, givens, bundle: getJevCandidates(board, 'jev') }); env.DB.close(); assert.deepEqual({ next_action: { type: t.question.type, instructions: t.question.instructions, criteria: t.question.criteria } }, calls[0].questions); assert.deepEqual(t.position.pencilMarks, calls[0].state.candidateDigits);
  const tie = await m.turn((await m.log('&issue=override')).turns[0].seq); assert.equal(tie.override.code, 'tie_order'); assert.equal(tie.agrees, false);
  const retried = await m.turn((await m.log('&issue=retry')).turns[0].seq); assert.deepEqual(retried.calls.map(c => [c.attempt, c.status, c.outcome]), [[1, 503, 'http_503'], [2, 200, 'ok']]);
  const wrong = await m.turn((await m.log('&issue=wrong_guess')).turns[0].seq); assert.equal(wrong.outcome.fits, false); assert.ok(wrong.outcome.undoneAtMove > wrong.turn); assert.ok(wrong.legalSteps.length > 1);
});
test('a Jagged file is made only on request, only about a Jev choice, and holds nothing that is not on its list', async () => {
  const m = await played(), log = (await m.log()).turns, target = log[8], t = await m.turn(target.seq), other = t.legalSteps.find(s => s.id !== t.proposal.id), url = `/api/reports/log/${m.id}/${target.seq}/evidence`;
  const post = (body, path = url) => m.c.json(path, { method: 'POST', body }), before = (await rowsFrom(m.env, 'SELECT count(*) AS n FROM telemetry'))[0].n;
  // Unknown and private-looking fields planted in the stored event never come out.
  const plant = { userId: ANA, guild: GUILD, note: 'PRIVATE-NOTE', authorization: 'Bearer PRIVATE-NOTE' }, stored = (await rowsFrom(m.env, 'SELECT event_json FROM match_events WHERE match_id=? AND sequence=?', m.id, target.seq))[0].event_json, e = JSON.parse(stored);
  Object.assign(e, plant); Object.assign(e.decision, plant, { raw: plant }); Object.assign(e.action, plant); e.decision.candidateEvidence.forEach(c => { Object.assign(c, plant); Object.assign(c.proof, plant); Object.assign(c.features, plant); }); e.decision.probabilities.extra = 'PRIVATE-NOTE';
  await m.env.DB.prepare('UPDATE match_events SET event_json=? WHERE match_id=? AND sequence=?').bind(JSON.stringify(e), m.id, target.seq).run();
  try {
    const { status, body } = await post({ expectedMove: other.id, reason: 'This row was nearly full, see https://evil.example/x or mail me@example.com, <@111111111111111111>' }); assert.equal(status, 200);
    assert.equal(body.label, 'Jagged'); assert.equal(body.report.jevAnswer.id, t.proposal.id); assert.equal(body.report.expectedMove.id, other.id); assert.equal(body.report.expectedMove.wasOfferedToJev, t.candidates.some(c => c.step.id === other.id)); assert.equal(body.report.removedFromReason, 3); assert.equal(body.candidates.length, t.candidates.length);
    for (const text of [JSON.stringify(body), JSON.stringify(await m.turn(target.seq))]) for (const secret of ['PRIVATE-NOTE', ANA, GUILD, 'evil.example', 'me@example.com', m.id, m.session.hash, 'test-key', 'requestId']) assert.ok(!text.includes(secret), secret);
    assert.deepEqual(Object.keys(body).sort(), ['asked', 'candidates', 'candidatesNotOffered', 'format', 'formatVersion', 'game', 'generatedAt', 'jevAnswer', 'label', 'missing', 'model', 'notes', 'outcome', 'played', 'position', 'report', 'timing', 'turn']);
  } finally { await m.env.DB.prepare('UPDATE match_events SET event_json=? WHERE match_id=? AND sequence=?').bind(stored, m.id, target.seq).run(); }
  for (const [body, code] of [[{ expectedMove: t.proposal.id, reason: 'better move' }, 'expected_step_is_jev_choice'], [{ expectedMove: 'place:00:9', reason: 'better move' }, 'expected_step_not_available'], [{ expectedMove: other.id, reason: ' ' }, 'reason_required'], [{ expectedMove: other.id, reason: 'x'.repeat(2000) }, 'reason_required'], [{ expectedMove: other.id, reason: 'better move', send: true }, 'unknown_request_field']]) assert.deepEqual(await post(body), { status: 422, body: { error: code } });
  const forced = (await m.log('&source=forced')).turns[0]; if (forced) assert.deepEqual(await post({ expectedMove: other.id, reason: 'better move' }, `/api/reports/log/${m.id}/${forced.seq}/evidence`), { status: 409, body: { error: 'not_reportable' } });
  assert.equal((await m.c.send(url, { method: 'POST', body: { expectedMove: other.id, reason: 'better move' }, csrf: false })).status, 403); assert.equal((await rowsFrom(m.env, 'SELECT count(*) AS n FROM telemetry'))[0].n, before, 'nothing is stored');
  await m.c.ctx.settle(); assert.ok((await rowsFrom(m.env, "SELECT properties_json AS p FROM operations WHERE name IN('http_request','security_rejected')")).every(r => !r.p.includes(m.id)), 'request metrics hold no match id');
});
test('a changed or older record is reported as missing, never filled in', async () => {
  const m = await played(), target = (await m.log()).turns[9], key = [m.id, target.seq], stored = (await rowsFrom(m.env, 'SELECT event_json FROM match_events WHERE match_id=? AND sequence=?', ...key))[0].event_json, set = json => m.env.DB.prepare('UPDATE match_events SET event_json=? WHERE match_id=? AND sequence=?').bind(json, ...key).run();
  try {
    const bare = JSON.parse(stored); for (const k of ['stateHash', 'candidateSetHash', 'candidateEvidence', 'probabilities', 'providerChoice', 'confidence', 'attempts', 'latencyMs']) delete bare.decision[k]; await set(JSON.stringify(bare));
    const t = await m.turn(target.seq); assert.equal(t.position, null); assert.equal(t.question, null); assert.equal(t.flag.allowed, false); assert.deepEqual(t.missing.map(x => x.field), ['position', 'candidates', 'question', 'choice', 'confidence', 'probabilities', 'latency', 'attempts']); assert.equal(t.proposal, null);
    const altered = JSON.parse(stored); altered.decision.candidateEvidence.pop(); await set(JSON.stringify(altered)); const u = await m.turn(target.seq); assert.ok(u.missing.some(x => x.field === 'candidates')); assert.equal(u.flag.allowed, false);
    assert.equal((await m.c.json('/api/reports/overview')).status, 200);
  } finally { await set(stored); }
  const rows = [{ seq: 1, attempts: 1, candidates: 4, source: 'jev', latencyMs: 9, inputTokens: 5, outputTokens: 1 }, { seq: 2, attempts: 0, candidates: 1, source: 'forced', latencyMs: 0 }, { seq: 3, attempts: 1, candidates: 3, source: 'jev', latencyMs: 9, inputTokens: 6, outputTokens: 1 }], call = (candidates, inputTokens) => ({ retry: 0, outcome: 'ok', candidates, inputTokens, outputTokens: 1, latencyMs: 5 });
  assert.deepEqual([...linkCalls(rows, [call(4, 5), call(3, 6)]).keys()], [1, 2, 3]); assert.deepEqual([...linkCalls(rows, [call(4, 5), call(4, 5), call(3, 6)]).keys()], [2], 'a call that was never played makes its neighbours uncertain');
});
test('the overview counts real results and decisions and says what they were counted from', async () => {
  const m = await played(), { status, body: o } = await m.c.json('/api/reports/overview'); assert.equal(status, 200); assert.equal(o.record.matches, 1); assert.equal(o.record.losses, 1); assert.equal(o.record.winRate, 0); assert.ok(o.record.winRateRange.upper > .5, 'one game proves little'); assert.equal(o.record.solves, 0); assert.equal(o.solveTimeMs.count, 0);
  const log = await m.log(), j = o.jev, jev = j.sources.find(s => s.source === 'jev'); assert.equal(j.steps, log.total); assert.equal(j.matchesRead, 1); assert.equal(j.matchesWithFinishedGrid, 1); assert.equal(j.sources.reduce((n, s) => n + s.steps, 0), j.steps); assert.equal(j.agreement.answers, jev.steps); assert.equal(j.agreement.played, jev.steps - 1);
  assert.equal(j.retries, 1); assert.equal(j.calls.failed, 1); assert.ok(j.calls.calls >= jev.steps + 1); assert.equal(j.latencyMs.count, jev.steps); assert.equal(j.confidenceBands.reduce((n, b) => n + b.answers, 0), jev.steps); assert.ok(jev.guesses >= 2 && jev.knownGuesses === jev.guesses && jev.rightGuesses < jev.guesses); assert.deepEqual(o.endings, [{ ending: 'only_opponent_solved', reason: null, matches: 1 }]); assert.deepEqual(o.rivals.map(r => r.opponent), ['jev']);
  for (const q of ['opponent=local', 'outcome=win', 'difficulty=easy', 'mode=ranked']) { const e = (await m.c.json(`/api/reports/overview?${q}`)).body; assert.equal(e.record.matches, 0, q); assert.equal(e.record.winRate, null); assert.equal(e.jev.steps, 0); }
  for (const q of ['scope=everyone', 'period=year', 'cursor=x', 'player=abc']) assert.equal((await m.c.json(`/api/reports/overview?${q}`)).status, 422, q);
});
test('only the owner opens a log, only after the match, and a daily puzzle is not handed out while its day runs', async () => {
  const env = environment({ TYPESAFE_API_KEY: 'test-key', FETCH: provider() }), noon = Date.parse(new Date(env.NOW()).toISOString().slice(0, 10)) + 43200000; env.clock.set(noon);
  const challenge = await publishChallenge(env, 'normal', GUESSING), ana = await player(env, ANA, 'Ana Ranked', [GUILD, CHANNEL]), ben = await player(env, BEN, 'Ben Peer', [GUILD, CHANNEL]), guest = await client(env);
  const id = await start(env, ana, ana.row, { mode: 'ranked', givens: GUESSING, challengeId: challenge, official: 1, context: { guildId: GUILD, channelId: CHANNEL } }); await run(env, ana, id, 4);
  const jev = async () => (await rowsFrom(env, "SELECT sequence AS s FROM match_events WHERE match_id=? AND json_extract(event_json,'$.decision.source')='jev' ORDER BY sequence", id))[0].s, seq = await jev();
  for (const path of [`/api/reports/log?match=${id}`, `/api/reports/log/${id}/${seq}`]) assert.deepEqual(await ana.json(path), { status: 409, body: { error: 'log_available_after_match' } }); assert.equal((await ana.json('/api/reports/log')).body.total, 0);
  await giveUp(ana, id); const t = (await ana.json(`/api/reports/log/${id}/${seq}`)).body; assert.equal(t.flag.allowed, false); assert.equal(t.flag.heldUntil, noon + 43200000); assert.ok(t.missing.some(x => x.field === 'fits'), 'nobody finished this grid');
  const body = { expectedMove: t.legalSteps.find(s => s.id !== t.proposal.id).id, reason: 'better move' }, file = () => ana.json(`/api/reports/log/${id}/${seq}/evidence`, { method: 'POST', body }); assert.deepEqual(await file(), { status: 409, body: { error: 'daily_puzzle_still_open' } });
  for (const [c, status] of [[ben, 403], [guest, 403]]) for (const [path, options] of [[`/api/reports/log?match=${id}`], [`/api/reports/log/${id}/${seq}`], [`/api/reports/log/${id}/${seq}/evidence`, { method: 'POST', body }]]) assert.equal((await c.json(path, options)).status, status, path);
  assert.equal((await (await client(env, { session: false })).json('/api/reports/log')).status, 401); assert.equal((await ana.json(`/api/reports/log/${id}/1`)).status, 404, 'the start event is no decision');
  env.clock.advance(43200000); const later = await file(); assert.equal(later.status, 200); assert.ok(!JSON.stringify(later.body).includes(ANA));
});
// ------------------------------------------------------------------------------------------------------------------------- scopes and naming
test('scopes are enforced on the server, players are named only as the leaderboards do, and no shared report holds an id', async () => {
  const env = environment(), challenge = await publishChallenge(env), ana = await player(env, ANA, 'Ana Ranked', [GUILD, CHANNEL]), ben = await player(env, BEN, 'Ben Peer'), anyone = await client(env, { session: false }), here = [GUILD, CHANNEL];
  const mine = [await result(env, { user: ANA, name: 'Ana Ranked', challenge, place: here })], others = [
    await result(env, { user: BEN, name: 'Ben Peer', challenge, place: here, humanMs: 70000 }), await result(env, { user: BEN, place: here, winner: 'jev', humanMs: null, jevMs: 80000 }), await result(env, { user: BEN, place: [GUILD, OTHER], winner: 'human' }),
    await result(env, { user: '666666666666666666', name: 'Cy Never Finished', place: here, winner: 'jev', humanMs: null, jevMs: 1000 }), await result(env, { user: '777777777777777777', name: 'Dee Practice', place: here, eligible: 0 }), await result(env, { owner: 'guest-session-hash', eligible: 0, reason: 'local_opponent' }), await result(env, { owner: 'guest-session-hash', eligible: 0, winner: 'draw', humanMs: null, eligibility: 'void', reason: 'abandoned' })];
  const get = async (c, path) => { const r = await c.json(path); assert.equal(r.status, 200, path); return r.body; };
  for (const scope of ['server', 'channel']) for (const path of ['overview', 'players', 'matches']) for (const c of [anyone, ben]) assert.deepEqual(await c.json(`/api/reports/${path}?scope=${scope}`), { status: 403, body: { error: 'fresh_discord_context_required' } });
  const world = await get(anyone, '/api/reports/overview?scope=world'); assert.equal(world.record.matches, 8); assert.equal(world.record.voided, 1); assert.equal(world.record.completed, 7); assert.equal(world.signedInPlayers, 4); assert.equal(world.guestSessions, 1); assert.deepEqual(world.rivals.map(r => [r.opponent, r.matches]).sort(), [['jev', 6], ['local', 1], ['unknown', 1]]);
  assert.equal((await get(ana, '/api/reports/overview?scope=server')).record.matches, 6); assert.equal((await get(ana, '/api/reports/overview?scope=channel')).record.matches, 5);
  const list = await get(ana, '/api/reports/players?scope=channel'); assert.deepEqual(list.players.map(p => [p.name, p.you, p.wins, p.losses]), [['Ben Peer', false, 1, 1], ['Ana Ranked', true, 1, 0]], 'an unfinished ranked attempt counts for a named player, and names nobody by itself'); assert.equal(list.unnamed.matches, 2);
  const secrets = [ANA, BEN, GUILD, CHANNEL, OTHER, challenge, 'guest-session-hash', 'Cy Never Finished', 'Dee Practice', ...others, ...(await rowsFrom(env, 'SELECT hash FROM sessions')).map(r => r.hash)];
  for (const scope of ['world', 'server', 'channel']) for (const path of ['overview', 'players', 'matches']) { const text = JSON.stringify(await get(ana, `/api/reports/${path}?scope=${scope}`)); for (const s of secrets) assert.ok(!text.includes(s), `${scope} ${path} holds ${s}`); assert.equal(text.includes(mine[0]), path === 'matches'); }
  // A reference shows nothing, is stable, works in its own scope only, and cannot be altered.
  const ref = async scope => (await get(ana, `/api/reports/players?scope=${scope}`)).players.find(p => p.name === 'Ben Peer').ref, refs = { world: await ref('world'), server: await ref('server'), channel: await ref('channel') }; assert.equal(new Set(Object.values(refs)).size, 3); assert.equal(await ref('server'), refs.server);
  for (const r of Object.values(refs)) { assert.match(r, /^[\w-]{70}$/); assert.ok(!Buffer.from(r, 'base64url').toString('latin1').includes(BEN)); }
  for (const from of Object.keys(refs)) for (const to of Object.keys(refs)) { const r = await ana.json(`/api/reports/matches?scope=${to}&player=${refs[from]}`); assert.equal(r.status, from === to ? 200 : 404, `${from} in ${to}`); if (from === to) assert.ok(r.body.matches.length && r.body.matches.every(x => x.name === 'Ben Peer' && !('id' in x) && !('reason' in x))); }
  const first = refs.world[0] === 'A' ? 'B' : 'A'; assert.equal((await ana.json(`/api/reports/overview?scope=world&player=${first}${refs.world.slice(1)}`)).status, 404); assert.equal((await ana.json(`/api/reports/overview?scope=me&player=${refs.world}`)).status, 422);
  const elsewhere = await player(env, '888888888888888888', 'Eve Elsewhere', [OTHER, OTHER]); assert.equal((await elsewhere.json(`/api/reports/matches?scope=server&player=${refs.server}`)).status, 404); assert.equal((await get(elsewhere, '/api/reports/overview?scope=server')).record.matches, 0);
});
test('every report stays within what D1 allows for one statement and one request', async () => {
  const env = environment(), ana = await player(env, ANA, 'Ana Ranked', [GUILD, CHANNEL]), base = env.DB; await result(env, { user: ANA, name: 'Ana Ranked', place: [GUILD, CHANNEL] }); let statements = 0;
  const ref = (await ana.json('/api/reports/players?scope=channel')).body.players[0].ref; await ana.ctx.settle();
  env.DB = { ...base, prepare(sql) { statements++; assert.ok(sql.length < 100000); assert.ok((sql.match(/\b(UNION|INTERSECT|EXCEPT)\b/g) ?? []).length < 5); const s = base.prepare(sql); return { ...s, bind(...v) { assert.ok(v.length <= 100); return s.bind(...v); } }; } };
  for (const path of ['overview', 'players', 'matches', 'log']) { statements = 0; const extra = path === 'log' ? '' : `&player=${ref}`; assert.equal((await ana.json(`/api/reports/${path}?scope=${path === 'log' ? 'me' : 'channel'}&difficulty=normal&period=week&mode=ranked&outcome=win&opponent=jev${extra}`)).status, 200, path); await ana.ctx.settle(); assert.ok(statements <= 45, `${path}: ${statements}`); }
});
