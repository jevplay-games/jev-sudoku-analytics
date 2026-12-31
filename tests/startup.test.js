import test from 'node:test';
import assert from 'node:assert/strict';
import { environment, context, publishChallenge, modelFetch } from './helpers.js';
import { openPage, browser } from './page.js';
import { handle } from '../server/worker.js';
import { issueSession } from '../server/security.js';
import { createMatch, expireReservations } from '../server/matches.js';
import { one } from '../server/db.js';
import { countSolutions } from '../public/shared/sudoku.js';
import { transformPuzzle, STARTER_PUZZLE } from '../public/shared/puzzle-transform.js';
const DISCORD = { DISCORD_CLIENT_ID: '123456789012345678', DISCORD_CLIENT_SECRET: 'fixture-secret' };
let visitor = 0;
function site(overrides = {}) {
  const env = environment(overrides), ctx = context(), ip = `198.19.0.${++visitor}`;
  const send = request => { request.headers.set('cf-connecting-ip', ip); return handle(request, env, ctx); };
  return { env, ctx, send, open: (options = {}) => openPage({ origin: env.APP_ORIGIN, send, ...options }), count: async where => (await one(env, `SELECT COUNT(*) AS n FROM matches WHERE ${where}`)).n,
    async signedIn() { await env.DB.prepare("INSERT OR IGNORE INTO users VALUES('9876543210','Player',NULL,?,?)").bind(env.NOW(), env.NOW()).run(); const client = browser(); client.cookie = `jev_session=${(await issueSession(env, { userId: '9876543210' })).raw}`; return client; } };
}
const waiting = page => () => page.text('phase-label') === 'YOUR MOVE STARTS THE RACE' && !page.$('new-game').disabled && page.text('notice') !== '';
const racing = page => () => page.text('phase-label') === 'RACE IN PROGRESS';
const down = async () => Response.json({ error: 'configuration_invalid' }, { status: 503 });
/** Enter the right digit in the cell the page has selected, through the keypad, as a player's first action. */
async function firstMove(page) {
  const cells = page.$('human-board').querySelectorAll('.cell'), givens = cells.map(c => Number(c.textContent) || 0), at = Number(page.document.activeElement.dataset.cell), digit = countSolutions(givens).solution[at];
  assert.equal(givens[at], 0, 'an empty cell is already selected');
  page.document.querySelector(`[data-digit="${digit}"]`).click();
  await page.until(() => cells[at].textContent === String(digit) && !page.$('erase').disabled, 'the first digit');
}
test('a clean guest has a board on entry, with no countdown, and the first digit starts the race', async () => {
  const s = site(), page = await s.open({ speed: 0.001 }); // timers a thousand times slower: anything that waits on one never happens here
  try {
    await page.until(waiting(page), 'the board'); assert.equal(page.text('timer'), '00:00'); assert.equal(page.$('give-up').disabled, true); await firstMove(page); assert.ok(racing(page)()); assert.equal(page.posts('/start').length, 0, 'the digit itself starts it');
    assert.deepEqual(page.posts('/api/matches').map(r => r.body.mode), ['practice']); assert.equal(await s.count('1'), 1); assert.deepEqual(page.confirms, []);
    assert.equal(page.text('opponent-name'), 'Local heuristic');
  } finally { await page.close(); }
});
test('Start new duel keeps its countdown', async () => {
  const s = site(), page = await s.open({ speed: 20 });
  try {
    await page.until(waiting(page), 'the board'); await firstMove(page); const seen = new Set(), button = page.$('new-game'); button.click();
    await page.until(() => { seen.add(button.textContent.trim()); return page.posts('/start').length === 1 && racing(page)(); }, 'the second race');
    assert.ok(seen.has('3') && seen.has('1')); assert.equal(page.confirms.length, 1);
  } finally { await page.close(); }
});
test('a reload rejoins the running race instead of forfeiting it or opening another', async () => {
  const s = site(), client = browser(); let page = await s.open({ client });
  try {
    await page.until(waiting(page), 'the board'); await firstMove(page); await page.close(); page = await s.open({ client }); await page.until(racing(page), 'the resumed race');
    assert.equal(page.posts('/api/matches').length, 0); assert.equal(page.posts('/actions').length, 0); assert.deepEqual(page.confirms, []); assert.equal(await s.count("status='running'"), 1);
  } finally { await page.close(); }
});
test('opening the page never spends the daily ranked attempt', async () => {
  const s = site({ ...DISCORD, TYPESAFE_API_KEY: 'test-only-not-a-real-key', FETCH: modelFetch() }); await publishChallenge(s.env, 'jev');
  const page = await s.open({ client: await s.signedIn() });
  try {
    await page.until(waiting(page), 'the board'); assert.equal(page.text('identity-label'), 'Player'); assert.equal(await s.count('official=1'), 0); assert.equal(page.text('eligibility-label'), 'Practice');
    page.$('mode').value = 'ranked'; page.$('new-game').click();
    await page.until(() => page.text('eligibility-label') === 'Daily ranked' && racing(page)(), 'the ranked race the player chose'); assert.equal(await s.count('official=1'), 1);
  } finally { await page.close(); await s.ctx.settle(); }
});
test('an auto-started board makes no provider call until the first input, however long it waits and however often it is reloaded', async () => {
  const FETCH = modelFetch(), s = site({ TYPESAFE_API_KEY: 'test-only-not-a-real-key', FETCH, PRACTICE_PACING_MS: '8000' }), client = browser(), ready = page => () => !page.$('notes').disabled && !page.$('new-game').disabled, boards = new Set();
  for (let visit = 0; visit < 3; visit++) {
    const page = await s.open({ client, speed: 100 }); // a polling page would ask for the match every 10 ms
    try {
      await page.until(ready(page), 'a playable board'); boards.add(client.localStorage.getItem('jev-current'));
      for (let i = 0; i < 5; i++) {
        s.env.clock.advance(120000); await new Promise(r => setTimeout(r, 15)); await s.ctx.settle();
        assert.equal(FETCH.calls.length, 0, `visit ${visit + 1}, ${2 * (i + 1)} minutes in`);
        for (const path of [`matches/${JSON.parse(client.localStorage.getItem('jev-current'))}`, 'me']) assert.equal((await s.send(new Request(`${s.env.APP_ORIGIN}/api/${path}`, { headers: { cookie: client.cookie } }))).status, 200);
        await s.ctx.settle();
      }
      assert.equal(FETCH.calls.length, 0, `visit ${visit + 1}`); assert.equal(page.text('jev-status'), 'Waiting for your first move');
      if (visit < 2) continue;
      const at = s.env.NOW(); await firstMove(page); await s.ctx.settle();
      assert.equal(FETCH.calls.length, 1, 'the first digit lets Jev prepare its first move'); assert.equal(page.text('opponent-name'), 'Jev');
      const row = await one(s.env, 'SELECT started_at,state_json FROM matches'), state = JSON.parse(row.state_json); assert.equal(row.started_at, at, 'the clock starts with the digit'); assert.equal(state.jev.revision, 0, 'the opponent has not moved in the meantime'); assert.equal(state.human.revision, 1);
      s.env.clock.advance(7900); await page.until(() => page.requests.filter(r => r.method === 'GET' && r.path.startsWith('/api/matches/')).length > 2, 'polling'); assert.equal(JSON.parse((await one(s.env, 'SELECT state_json FROM matches')).state_json).jev.revision, 0, 'Jev gets its full pacing delay, no less');
    } finally { await page.close(); await s.ctx.settle(); }
  }
  assert.equal(boards.size, 1, 'every visit shows the same board'); assert.equal(await s.count('1'), 1);
});
test('a pencil mark starts the race too, and a refused digit does not', async () => {
  const s = site(), page = await s.open({ speed: 20 });
  try {
    await page.until(waiting(page), 'the board'); const id = JSON.parse(page.client.localStorage.getItem('jev-current')), headers = { cookie: page.client.cookie, origin: s.env.APP_ORIGIN, 'content-type': 'application/json', 'x-csrf-token': (await one(s.env, 'SELECT csrf FROM sessions')).csrf };
    const act = (action, revision = 0) => s.send(new Request(`${s.env.APP_ORIGIN}/api/matches/${id}/actions`, { method: 'POST', headers, body: JSON.stringify({ requestId: crypto.randomUUID(), expectedHumanRevision: revision, action }) }));
    const givens = JSON.parse((await one(s.env, 'SELECT state_json FROM matches')).state_json).givens, clue = givens.findIndex(Boolean);
    for (const [action, revision, status] of [[{ kind: 'set', cell: clue, digit: 1 }, 0, 422], [{ kind: 'undo' }, 0, 422], [{ kind: 'forfeit' }, 0, 409], [{ kind: 'set', cell: givens.indexOf(0), digit: 1 }, 3, 409]]) assert.equal((await act(action, revision)).status, status);
    assert.equal(await s.count("status='ready'"), 1);
    page.$('notes').click(); page.document.querySelector('[data-digit="5"]').click(); await page.until(racing(page), 'the race'); assert.equal(page.posts('/start').length, 1); assert.equal(page.posts('/actions').length, 0);
  } finally { await page.close(); }
});
test('Start new duel takes the place of an untouched board without a loss on the record; a page load never replaces one', async () => {
  const s = site({ MAX_ACTIVE_MATCHES: '1' }), page = await s.open({ speed: 20 });
  try {
    await page.until(waiting(page), 'the board'); page.$('new-game').click(); await page.until(racing(page), 'the new race');
    assert.deepEqual(page.confirms, []); assert.equal(await s.count('1'), 1); assert.equal((await one(s.env, 'SELECT COUNT(*) AS n FROM results')).n, 0);
  } finally { await page.close(); }
  const t = site(), row = (await issueSession(t.env)).row, first = await createMatch(t.env, row, { requestId: 'page-load-1', clock: 'first-input' });
  assert.ok(first.givens && first.human && first.phase === 'ready');
  await assert.rejects(createMatch(t.env, row, { requestId: 'page-load-2', clock: 'first-input' }), new RegExp(`active_match_exists:${first.id}`));
  await assert.rejects(createMatch(t.env, row, { requestId: 'ranked-wait', clock: 'first-input', mode: 'ranked' }), /invalid_configuration/);
  const reserved = await createMatch(t.env, row, { requestId: 'asked-for-1' }); assert.equal(reserved.givens, null, 'an ordinary reservation still withholds its clues'); assert.equal(await t.count('1'), 1);
  const later = (await issueSession(t.env)).row; await createMatch(t.env, later, { requestId: 'page-load-3', clock: 'first-input' });
  t.env.clock.advance(3600000); await expireReservations(t.env); assert.equal(await t.count("status='ready'"), 1, 'an untouched board outlives the five-minute reservation'); t.env.clock.advance(86400000); await expireReservations(t.env); assert.equal(await t.count("status='ready'"), 0);
});
test('a guest who followed a Discord launch link plays now and is still told to sign in', async () => {
  const s = site(DISCORD), page = await s.open({ hash: '#launch=anything' });
  try { await page.until(() => waiting(page)() && /Sign in with the account/.test(page.text('notice')), 'the race and the notice'); } finally { await page.close(); }
});
test('a first visit while the server is away gets a labelled local board', async () => {
  for (const send of [down, async () => { throw new TypeError('Failed to fetch'); }]) {
    const s = site(), page = await s.open({ send });
    try {
      await page.until(racing(page), 'the local race'); await firstMove(page);
      assert.equal(page.text('opponent-name'), 'Local heuristic'); assert.equal(page.text('opponent-badge'), 'HEURISTIC'); assert.equal(page.text('connection-label'), 'Offline practice');
      assert.ok(page.requests.every(r => r.path === '/api/me'), 'nothing was sent that could change a server match'); assert.equal(page.client.localStorage.getItem('jev-current'), null);
    } finally { await page.close(); }
  }
});
test('Start new duel leaves the local board for the server once it answers, and keeps it while it does not', async () => {
  const s = site(); let up = false; const page = await s.open({ speed: 20, send: r => up ? s.send(r) : down() });
  try {
    await page.until(() => page.text('connection-label') === 'Offline practice', 'the local race');
    page.$('new-game').click(); await page.until(() => /configuration invalid/.test(page.text('notice')), 'the refusal'); assert.ok(racing(page)(), 'the local race goes on');
    up = true; page.$('new-game').click(); await page.until(() => page.posts('/start').length === 1 && racing(page)(), 'the server race'); assert.equal(page.text('connection-label'), 'Connected'); assert.equal(await s.count('1'), 1);
  } finally { await page.close(); }
});
test('a saved attempt the server cannot confirm is left alone', async () => {
  const s = site(), client = browser(); let page = await s.open({ client });
  try {
    await page.until(waiting(page), 'the board'); await firstMove(page); await page.close(); const saved = client.localStorage.getItem('jev-current');
    page = await s.open({ client, send: down }); await page.until(() => /unreachable/.test(page.text('notice')), 'the notice');
    assert.equal(page.text('phase-label'), 'READY TO PLAY'); assert.equal(page.$('offline-button').hidden, false); assert.equal(client.localStorage.getItem('jev-current'), saved); assert.equal(page.posts('').length, 0); assert.equal(await s.count("status='running'"), 1);
  } finally { await page.close(); }
});
test('a create whose answer was lost is resumed, and an unsettled one is not papered over with a local board', async () => {
  const s = site(); let mode = 'lose';
  const send = async r => { const create = r.method === 'POST' && r.url.endsWith('/api/matches'); if (create && mode === 'down') mode = 'dead'; if (mode === 'dead') return down(); const response = await s.send(r); return create && mode === 'lose' ? down() : response; };
  let page = await s.open({ send });
  try {
    await page.until(waiting(page), 'the resumed board'); assert.equal(await s.count('1'), 1); assert.equal(page.posts('/api/matches').length, 1); await page.close();
    mode = 'down'; page = await s.open({ send }); await page.until(() => /configuration invalid/.test(page.text('notice')), 'the error'); await new Promise(r => setTimeout(r, 30)); assert.equal(page.text('phase-label'), 'READY TO PLAY');
  } finally { await page.close(); }
});
test('Discord never answering the Activity handshake does not hold up the first board, and a late answer changes nothing', async () => {
  const sdk = 'export class DiscordSDK{constructor(){globalThis.sdkCalls=[];this.commands={authorize:async()=>{globalThis.sdkCalls.push("authorize");return{code:"late"};}};}ready(){return new Promise(done=>{globalThis.answer=done;});}}';
  const s = site(DISCORD), client = browser(); client.framed = true; const page = await s.open({ client, sdk, speed: 50, search: '?frame_id=1&instance_id=2&platform=desktop' });
  try {
    await page.until(racing(page), 'the race'); await firstMove(page); assert.match(page.text('notice') + page.text('connection-label'), /Offline practice/);
    globalThis.answer(); await new Promise(r => setTimeout(r, 30)); assert.deepEqual(globalThis.sdkCalls, []); assert.ok(racing(page)()); assert.equal(await s.count('1'), 0);
  } finally { await page.close(); }
});
test('closed pages give their live slot back long before their match is voided', async () => {
  const s = site({ MAX_ACTIVE_MATCHES: '2' }), guest = async () => (await issueSession(s.env)).row, open = async key => createMatch(s.env, await guest(), { requestId: `visitor-${key}`, mode: 'practice' });
  await open('one'); await open('two'); await assert.rejects(open('three'), /active_match_limit/);
  const page = await s.open(); try { await page.until(racing(page), 'the local race'); assert.match(page.text('notice'), /Every live duel slot is in use right now\. This is a local practice board/); } finally { await page.close(); }
  s.env.clock.advance(91000); await open('four'); assert.equal(await s.count("status!='finished'"), 3, 'the silent matches can still be resumed');
});
test('the starter board is a pool puzzle and stays uniquely solvable after its transform', async () => {
  const { env } = site(); assert.ok(await one(env, 'SELECT 1 AS x FROM puzzle_pool WHERE givens=?', STARTER_PUZZLE));
  for (let i = 0; i < 5; i++) assert.equal(countSolutions([...transformPuzzle(STARTER_PUZZLE)].map(Number)).count, 1);
});
