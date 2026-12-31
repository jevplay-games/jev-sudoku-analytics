// The Google Tag Manager loader (public/site-tags.js) and the events (public/track.js), offline: nothing here contacts Google.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { environment, context, client as api, publishChallenge, modelFetch, PUZZLE } from './helpers.js';
import { openPage, browser } from './page.js';
import { handle } from '../server/worker.js';
import { issueSession } from '../server/security.js';
import { countSolutions } from '../public/shared/sudoku.js';
import { trackMatch } from '../public/track.js';
const read = name => readFileSync(new URL('../public/' + name, import.meta.url), 'utf8'), loader = read('site-tags.js'), html = read('index.html'), LIVE = 'https://sudoku.jevplay.games/';
function load(href, referrer = '') {
  const scripts = [], window = {};
  vm.runInNewContext(loader, { window, location: { href }, document: { referrer, createElement: () => ({}), head: { append: s => scripts.push(s.src) } }, URL, URLSearchParams, Date });
  // Array.from: the loader pushes the arguments object, as gtag.js requires.
  return { scripts, layer: window.dataLayer && JSON.parse(JSON.stringify(window.dataLayer.map(e => e.length === undefined ? e : Array.from(e)))) };
}
test('the loader is in the head before every module and is the only place with the container id', () => {
  assert.ok(html.indexOf('<script src="/site-tags.js"></script>') > 0 && html.indexOf('/site-tags.js') < html.indexOf('type="module"'));
  assert.equal(html.match(/GTM-|googletagmanager/g), null, 'no inline snippet and no noscript frame'); assert.equal(loader.match(/GTM-[A-Z0-9]+/g).length, 1);
  for (const file of ['game.js', 'reports.js', 'track.js']) assert.doesNotMatch(read(file), /GTM-/);
});
test('the loader runs on the live host only, and never for a Discord Activity', () => {
  for (const href of ['http://127.0.0.1:3000/', 'https://typedoku.jevplay.games/', 'https://jevplay.games/', 'https://sudoku.jevplay.games.evil.example/', 'https://123.discordsays.com/?frame_id=1', LIVE + '?frame_id=1&instance_id=2'])
    assert.deepEqual(load(href), { scripts: [], layer: undefined }, href);
  assert.deepEqual(load(LIVE).scripts, ['https://www.googletagmanager.com/gtm.js?id=GTM-PK3C7KPB']);
});
test('consent defaults come first, then the cleaned address, then the container', () => {
  const { layer } = load(LIVE + '?utm_source=x&launch=SECRET&utm_campaign=y#launch=SECRET', 'https://ref.example/private?q=SECRET');
  assert.deepEqual(layer.map(e => Array.isArray(e) ? e.slice(0, 2).map(v => typeof v === 'string' ? v : 'values').join(' ') : Object.keys(e).join(' ')), ['consent default', 'consent default', 'set values', 'page_location page_referrer', 'gtm.start event']);
  for (const [, , values] of layer.slice(0, 2)) for (const ad of ['ad_storage', 'ad_user_data', 'ad_personalization']) assert.equal(values[ad], 'denied');
  assert.equal(layer[0][2].analytics_storage, 'granted'); assert.equal(layer[0][2].region, undefined);
  assert.equal(layer[1][2].analytics_storage, 'denied'); assert.equal(new Set(layer[1][2].region).size, 32); for (const code of ['DE', 'FR', 'IS', 'LI', 'NO', 'GB', 'CH']) assert.ok(layer[1][2].region.includes(code), code);
  const page = { page_location: LIVE + '?utm_source=x&utm_campaign=y', page_referrer: 'https://ref.example' };
  assert.deepEqual(layer[2], ['set', page]); assert.deepEqual(layer[3], page); assert.doesNotMatch(JSON.stringify(layer), /SECRET|private/);
});
test('the referrer keeps its path only for this site', () => {
  for (const [from, sent] of [[LIVE + 'x?launch=1#y', LIVE + 'x'], ['https://jevplay.games/a?b=1', 'https://jevplay.games'], ['', '']]) assert.equal(load(LIVE, from).layer[3].page_referrer, sent);
});
test('only pages outside Discord may load Google, and nothing inline is allowed', async () => {
  const c = await api(environment()), csp = async path => (await c.send(path)).headers.get('content-security-policy'), page = await csp('/');
  assert.match(page, /script-src 'self' https:\/\/www\.googletagmanager\.com;/); assert.match(page, /img-src 'self' data: https:\/\/www\.googletagmanager\.com https:\/\/\*\.google-analytics\.com;/);
  assert.match(page, /connect-src 'self' https:\/\/www\.googletagmanager\.com https:\/\/\*\.google-analytics\.com;/); assert.doesNotMatch(page, /unsafe/);
  assert.doesNotMatch(await csp('/?frame_id=1'), /google/); assert.doesNotMatch(await csp('/api/health'), /google/);
});

// ---- Events: the real page script against the real Worker handler, with the provider stubbed. ----
const KEYS = ['event', 'game_name', 'opponent', 'difficulty', 'ranked', 'result', 'method', 'content_type', 'content_id', 'export_format', 'results_count'];
const LOCAL = { game_name: 'sudoku', opponent: 'local', difficulty: 'jev', ranked: false }, start = (game = LOCAL) => ({ event: 'game_start', ...game }), finish = (result, game = LOCAL) => ({ event: 'game_finish', ...game, result });
const waiting = page => () => page.text('phase-label') === 'YOUR MOVE STARTS THE RACE' && !page.$('new-game').disabled && page.text('notice') !== '', phase = (page, label) => () => page.text('phase-label') === label;
let visitor = 0;
function site(t, { tags = true, ...overrides } = {}) {
  const env = environment(overrides), ctx = context(), ip = `198.19.2.${++visitor}`, events = [], pages = [], send = request => { request.headers.set('cf-connecting-ip', ip); return handle(request, env, ctx); };
  if (tags) globalThis.dataLayer = events;
  t.after(async () => { delete globalThis.dataLayer; for (const page of pages) await page.close(); await ctx.settle(); });
  return { env, ctx, send, events, async open(options = {}) { const page = await openPage({ origin: env.APP_ORIGIN, send, speed: 20, ...options }); pages.push(page); return page; },
    take() { const all = events.splice(0); for (const e of all) assert.deepEqual(Object.keys(e), KEYS, 'every push sets every key'); return all.map(e => Object.fromEntries(Object.entries(e).filter(([, v]) => v !== undefined))); },
    async signIn(client) { await env.DB.prepare("INSERT OR IGNORE INTO users VALUES('9876543210','Player',NULL,?,?)").bind(env.NOW(), env.NOW()).run(); client.cookie = `jev_session=${(await issueSession(env, { userId: '9876543210' })).raw}`; } };
}
const board = page => page.$('human-board').querySelectorAll('.cell'), values = page => board(page).map(c => Number(c.textContent) || 0);
/** Enter the right digit in the first empty cell, or in all of them. */
async function play(page, { all = false } = {}) {
  const { solution } = countSolutions(values(page));
  do { const at = values(page).indexOf(0); board(page)[at].click(); page.document.querySelector(`[data-digit="${solution[at]}"]`).click(); await page.until(() => board(page)[at].textContent === String(solution[at]) && (!page.$('erase').disabled || !values(page).includes(0)), 'the digit'); } while (all && values(page).includes(0));
}
test('one start at the first confirmed digit, one finish at the end, and a reload repeats neither', async t => {
  const s = site(t), client = browser(); let page = await s.open({ client });
  await page.until(waiting(page), 'the board'); assert.deepEqual(s.take(), [], 'opening the page puts up a board but nobody has played');
  await play(page); await play(page); assert.deepEqual(s.take(), [start()]);
  await page.close(); page = await s.open({ client }); await page.until(phase(page, 'RACE IN PROGRESS'), 'the resumed race'); assert.deepEqual(s.take(), [], 'a resumed race does not start again');
  await play(page, { all: true }); assert.deepEqual(s.take(), [], 'the result waits for the end of the second'); s.env.clock.advance(1500);
  await page.until(phase(page, 'DUEL COMPLETE'), 'the end'); assert.deepEqual(s.take(), [finish('win')]);
  page.$('replay-button').click(); await page.until(phase(page, 'REPLAY'), 'the replay'); page.$('replay-slider').value = '3'; page.$('replay-slider').dispatch('input'); page.$('exit-replay').click(); await page.until(phase(page, 'DUEL COMPLETE'), 'the end again'); assert.deepEqual(s.take(), [], 'a replay reports nothing');
  await page.close(); page = await s.open({ client }); await page.until(waiting(page), 'a new board'); assert.ok(page.requests.some(r => r.method === 'GET' && r.path.startsWith('/api/matches/')), 'the finished match was loaded first'); assert.deepEqual(s.take(), [], 'a finished match does not finish again');
});
test('a refused digit reports nothing, and a pencil mark starts the race', async t => {
  const s = site(t); let refuse = true; const page = await s.open({ send: r => refuse && r.url.endsWith('/actions') ? Response.json({ error: 'action_rate_limit' }, { status: 429 }) : s.send(r) });
  await page.until(waiting(page), 'the board'); const at = values(page).indexOf(0), digit = countSolutions(values(page)).solution[at]; board(page)[at].click(); page.document.querySelector(`[data-digit="${digit}"]`).click();
  await page.until(() => /rate limit/.test(page.text('notice')), 'the refusal'); assert.deepEqual(s.take(), []);
  refuse = false; page.$('notes').click(); page.document.querySelector('[data-digit="5"]').click(); await page.until(phase(page, 'RACE IN PROGRESS'), 'the race'); assert.deepEqual(s.take(), [start()]);
});
test('a duel given up is resigned, also when Start new duel replaces it, and no value is left over', async t => {
  const s = site(t), page = await s.open(); await page.until(waiting(page), 'the board'); await play(page); s.take();
  page.$('give-up').click(); await page.until(phase(page, 'DUEL COMPLETE'), 'the end'); assert.deepEqual(s.take(), [finish('resigned')]);
  const easy = { ...LOCAL, difficulty: 'easy' }; page.document.querySelector('[data-difficulty="easy"]').click();
  page.$('new-game').click(); await page.until(() => page.posts('/start').length === 1 && !page.$('new-game').disabled, 'the second race'); assert.deepEqual(s.take(), [start(easy)]);
  page.$('new-game').click(); await page.until(() => page.posts('/start').length === 2 && !page.$('new-game').disabled, 'the third race'); assert.deepEqual(s.take(), [finish('resigned', easy), start(easy)]);
});
test('a ranked Jev duel stays jev and ranked after its answers are revealed', async t => {
  const s = site(t, { DISCORD_CLIENT_ID: '123456789012345678', DISCORD_CLIENT_SECRET: 'fixture-secret', TYPESAFE_API_KEY: 'test-only-not-a-real-key', FETCH: modelFetch() }), client = browser(); await publishChallenge(s.env, 'jev', PUZZLE); await s.signIn(client);
  const page = await s.open({ client }), game = { ...LOCAL, opponent: 'jev', ranked: true }; await page.until(waiting(page), 'the board'); page.$('mode').value = 'ranked'; page.$('new-game').click();
  await page.until(() => page.text('eligibility-label') === 'Daily ranked' && phase(page, 'RACE IN PROGRESS')() && !page.$('new-game').disabled, 'the ranked race'); assert.deepEqual(s.take(), [start(game)]);
  page.$('reveal').click(); await page.until(() => page.text('eligibility-label') === 'Practice', 'the answers'); page.$('give-up').click(); await page.until(phase(page, 'DUEL COMPLETE'), 'the end'); assert.deepEqual(s.take(), [finish('resigned', game)]);
});
test('a local race counts from the first digit, and an offline copy with digits reports its finish only', async t => {
  const s = site(t); let up = false; const send = r => { if (!up) throw new TypeError('offline'); return s.send(r); };
  let page = await s.open({ send }); await page.until(phase(page, 'RACE IN PROGRESS'), 'the local race'); assert.deepEqual(s.take(), [], 'it runs from the page load, but nobody has played');
  await play(page); page.$('give-up').click(); assert.deepEqual(s.take(), [start(), finish('resigned')]); await page.close();
  up = true; page = await s.open({ send }); await page.until(waiting(page), 'the server board'); await play(page); assert.deepEqual(s.take(), [start()]);
  page.$('offline-button').click(); await page.until(() => page.text('connection-label') === 'Offline copy', 'the copy'); assert.deepEqual(s.take(), []); page.$('give-up').click(); assert.deepEqual(s.take(), [finish('resigned')]);
});
test('every other result, a match that never started, a fallback, and a second tab', async t => {
  const store = new Map(), before = Object.getOwnPropertyDescriptor(globalThis, 'localStorage'); Object.defineProperty(globalThis, 'localStorage', { value: { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) }, configurable: true, writable: true });
  t.after(() => before ? Object.defineProperty(globalThis, 'localStorage', before) : delete globalThis.localStorage);
  const s = site(t), state = (id, phase, more = {}) => ({ id, phase, outcome: 'pending', eligibility: 'practice', opponent: 'Jev', config: { difficulty: 'hard', mode: 'practice' }, human: { revision: 1, forfeited: false }, ...more }), game = { ...LOCAL, opponent: 'jev', difficulty: 'hard' };
  for (const [id, result, end] of [['a', 'loss', { outcome: 'jev' }], ['b', 'draw', { outcome: 'draw' }], ['c', 'no_contest', { outcome: 'draw', eligibility: 'void' }], ['d', 'win', { outcome: 'human', opponent: 'Heuristic fallback' }]]) {
    trackMatch(state(id, 'ready')); trackMatch(state(id, 'running')); trackMatch(state(id, 'settling')); trackMatch(state(id, 'finished', end)); trackMatch(state(id, 'finished', end)); assert.deepEqual(s.take(), [start(game), finish(result, game)], result);
  }
  trackMatch(state('e', 'ready')); trackMatch(state('e', 'finished', { eligibility: 'void', outcome: 'draw' })); assert.deepEqual(s.take(), [], 'an expired reservation');
  const other = await import('../public/track.js?tab=2'); trackMatch(state('f', 'ready')); other.trackMatch(state('f', 'ready')); trackMatch(state('f', 'running')); other.trackMatch(state('f', 'running')); assert.deepEqual(s.take(), [start(game)]);
  other.trackMatch(state('f', 'finished', { outcome: 'jev' })); trackMatch(state('f', 'finished', { outcome: 'jev' })); assert.deepEqual(s.take(), [finish('loss', game)]);
});
test('reports and exports: chosen by the player, once, with no private data', async t => {
  const s = site(t), page = await s.open({ hash: '#reports' }), view = name => page.document.querySelector(`[data-view="${name}"]`), report = content_id => ({ event: 'select_content', game_name: 'sudoku', content_type: 'report', content_id });
  await page.until(() => /No finished matches/.test(page.text('overview-content')), 'the overview'); assert.deepEqual(s.take(), [], 'a page load at #reports');
  view('play').click(); await page.until(waiting(page), 'the board'); await play(page); page.$('give-up').click(); await page.until(phase(page, 'DUEL COMPLETE'), 'the end'); s.take();
  view('reports').click(); view('reports').click(); view('profile').click(); view('profile').click(); page.back(); page.back(); page.$('back-to-game').click(); view('reports').click(); assert.deepEqual(s.take(), ['overview', 'profile', 'profile'].map(report));
  page.$('back-to-game').click(); page.$('analysis-button').click(); assert.deepEqual(s.take(), [report('analytics')]);
  const url = Object.getOwnPropertyDescriptor(URL, 'createObjectURL'), revoke = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL'); URL.createObjectURL = () => 'blob:test'; URL.revokeObjectURL = () => {};
  try { for (const format of ['json', 'csv']) { page.$(`export-${format}`).click(); await page.until(() => s.events.length, format); assert.deepEqual(s.take(), [{ event: 'export_data', game_name: 'sudoku', export_format: format }]); } await new Promise(r => setTimeout(r, 80)); }
  finally { Object.defineProperty(URL, 'createObjectURL', url); Object.defineProperty(URL, 'revokeObjectURL', revoke); }
});
test('a completed sign-in is reported once, and an abandoned one never', async t => {
  const s = site(t, { DISCORD_CLIENT_ID: '123456789012345678', DISCORD_CLIENT_SECRET: 'fixture-secret' }), client = browser(), KEY = 'jev-login-started', visit = async () => { const page = await s.open({ client }); await page.until(waiting(page), 'the board'); return page; };
  let page = await visit(); page.$('login').click(); assert.equal(client.sessionStorage.getItem(KEY), '1'); await page.close();
  page = await visit(); assert.equal(client.sessionStorage.getItem(KEY), null); assert.deepEqual(s.take(), [], 'returned as a guest'); page.$('login').click(); await page.close();
  await s.signIn(client); page = await visit(); assert.deepEqual(s.take(), [{ event: 'login', game_name: 'sudoku', method: 'Discord' }]); await page.close(); await visit(); assert.deepEqual(s.take(), [], 'already signed in');
});
test('without the loader the page plays and nothing is recorded', async t => {
  const s = site(t, { tags: false }), page = await s.open(); await page.until(waiting(page), 'the board'); await play(page); page.$('login').click();
  assert.equal(globalThis.dataLayer, undefined); assert.equal(page.client.localStorage.getItem('jev-counted'), null); assert.equal(page.client.sessionStorage.getItem('jev-login-started'), null);
});
