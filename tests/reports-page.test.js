import test from 'node:test';
import assert from 'node:assert/strict';
import { environment, context } from './helpers.js';
import { openPage } from './page.js';
import { handle } from '../server/worker.js';
import { countSolutions } from '../public/shared/sudoku.js';
let visitor = 0;
/** Answers with an even spread and the first step a little ahead, so every opponent step has other steps to prefer. */
const answer = async (url, o) => { const ids = Object.keys(JSON.parse(o.body).questions.next_action.criteria), rest = Math.floor(60 / (ids.length - 1)) / 100;
  return Response.json({ model: 'jev-1.13.0', answers: { next_action: { type: 'choice', choice: ids[0], confidence: .4, probabilities: Object.fromEntries(ids.map((id, i) => [id, i ? rest : Number((1 - rest * (ids.length - 1)).toFixed(2))])) } }, usage: { input_tokens: 50, output_tokens: 5 } }); };
function site(overrides = {}) {
  const env = environment(overrides), ctx = context(), ip = `198.19.1.${++visitor}`, send = request => { request.headers.set('cf-connecting-ip', ip); return handle(request, env, ctx); };
  return { env, ctx, send, open: (options = {}) => openPage({ origin: env.APP_ORIGIN, send, ...options }) };
}
const text = n => n.textContent, find = (box, label) => box.querySelectorAll('button').find(b => text(b) === label), view = (page, name) => page.document.querySelector(`[data-view="${name}"]`), scope = (page, name) => page.$('report-scope').querySelector(`[data-scope="${name}"]`);
const waiting = page => () => page.text('phase-label') === 'YOUR MOVE STARTS THE RACE' && !page.$('new-game').disabled && page.text('notice') !== '', racing = page => () => page.text('phase-label') === 'RACE IN PROGRESS' && !page.$('erase').disabled;
async function move(page) {
  const cells = page.$('human-board').querySelectorAll('.cell'), values = cells.map(c => Number(c.textContent) || 0), at = values.indexOf(0), digit = countSolutions(values).solution[at];
  cells[at].click(); page.document.querySelector(`[data-digit="${digit}"]`).click(); await page.until(() => text(cells[at]) === String(digit) && !page.$('erase').disabled, 'the digit');
}
/** A race with a few recorded opponent steps that the player then gives up, all through the page and its own server. */
async function finish(s, page, steps = 4) {
  await page.until(waiting(page), 'the board'); await move(page); const id = page.requests.find(r => r.path.endsWith('/actions')).path.split('/')[3]; await s.ctx.settle();
  for (let i = 0; i < steps; i++) { s.env.clock.advance(1000); await s.send(new Request(`${s.env.APP_ORIGIN}/api/matches/${id}`, { headers: { cookie: page.client.cookie } })); await s.ctx.settle(); }
  page.$('give-up').click(); await page.until(() => page.text('phase-label') === 'DUEL COMPLETE', 'the end'); await s.ctx.settle(); return id;
}
test('Play and Reports are separate views, and a running race is untouched by a visit to Reports', async () => {
  const s = site(), page = await s.open(); try {
    await page.until(waiting(page), 'the board'); assert.equal(page.$('view-reports').hidden, true); await move(page); await page.until(racing(page), 'the race');
    const shown = () => page.$('human-board').querySelectorAll('.cell').map(text).join(), before = shown(), posts = () => page.requests.filter(r => r.method === 'POST').length, sent = posts();
    view(page, 'reports').click(); assert.equal(page.$('view-play').hidden, true); assert.equal(page.$('view-reports').hidden, false); assert.equal(page.$('view-overview').hidden, false); assert.equal(view(page, 'reports').getAttribute('aria-current'), 'page'); assert.equal(view(page, 'play').getAttribute('aria-current'), 'false'); assert.match(page.text('race-text'), /still running/);
    await page.until(() => /No finished matches/.test(page.text('overview-content')), 'an honest empty overview');
    // Every section keeps its own filters or none, and the keyboard moves between sections.
    view(page, 'profile').click(); assert.equal(page.$('report-filters').hidden, true); assert.equal(page.$('view-overview').hidden, true); page.$('tab-profile').dispatch('keydown', { key: 'ArrowRight' }); assert.equal(page.$('view-overview').hidden, false); assert.equal(page.document.activeElement.id, 'tab-overview'); assert.equal(page.$('tab-overview').getAttribute('aria-selected'), 'true');
    page.back(); assert.equal(page.$('view-play').hidden, false); page.back(); assert.equal(page.$('view-reports').hidden, false); page.$('back-to-game').click(); assert.equal(page.$('view-play').hidden, false); assert.equal(page.$('view-reports').hidden, true);
    assert.equal(shown(), before); assert.equal(posts(), sent, 'looking at reports sends no command'); assert.deepEqual(page.confirms, []); await move(page);
  } finally { await page.close(); }
});
test('a visit that opens on #reports still puts one board up behind it', async () => {
  const s = site(), page = await s.open({ hash: '#reports' }); try {
    await page.until(() => /No finished matches/.test(page.text('overview-content')), 'the overview'); assert.equal(page.$('view-play').hidden, true); assert.equal(page.posts('/api/matches').length, 1); assert.equal((await s.env.DB.prepare('SELECT count(*) AS n FROM sessions').first()).n, 1);
    view(page, 'play').click(); await page.until(waiting(page), 'the board'); await move(page); assert.ok(racing(page)());
  } finally { await page.close(); }
});
test('a finished race leads from the overview to the Jev log, and a Jev decision to a Jagged file', async () => {
  const s = site({ TYPESAFE_API_KEY: 'test-key', FETCH: answer }), page = await s.open(); try {
    const id = await finish(s, page); view(page, 'reports').click(); await page.until(() => /Who decided each step/.test(page.text('overview-content')), 'the overview'); assert.match(page.text('overview-content'), /0 \/ 1 \/ 0/); assert.match(page.text('overview-content'), /0 of 1/); assert.match(page.text('race-text'), /last race is over/);
    view(page, 'matches').click(); await page.until(() => find(page.$('matches-content'), 'Jev log'), 'the match list'); find(page.$('matches-content'), 'Report').click(); await page.until(() => !page.$('analytics-log').hidden, 'the match report'); assert.ok(page.requests.at(-1).path.includes(id)); page.$('analytics-log').click(); assert.equal(page.$('view-log').hidden, false);
    await page.until(() => find(page.$('log-content'), 'Inspect'), 'the log'); page.$('log-source').value = 'jev'; page.$('log-source').dispatch('change'); await page.until(() => page.requests.at(-1).path.includes('source=jev') && page.$('log-content').getAttribute('aria-busy') === 'false', 'the filter');
    find(page.$('log-content'), 'Inspect').click(); const detail = page.$('log-detail'); await page.until(() => find(detail, 'Review the evidence file'), 'the decision');
    assert.match(text(detail), /A validated Jev answer was used/); assert.match(text(detail), /No reasoning is returned or recorded/); assert.match(text(detail), /Question and criteria sent to Jev/);
    const boards = detail.querySelectorAll('.log-board'); assert.deepEqual(boards.map(b => b.getAttribute('aria-label')), ['Opponent board before this step', 'Opponent board after this step']); for (const b of boards) { assert.equal(b.querySelectorAll('.cell').length, 81); assert.equal(b.querySelectorAll('.is-played').length, 1); }
    const form = detail.querySelector('form'), submit = () => form.dispatch('submit'); submit(); assert.match(page.text('flag-status'), /Choose the step/); page.$('flag-move').value = page.$('flag-move').querySelectorAll('option')[1].getAttribute('value'); submit(); await page.until(() => /in a few words/.test(page.text('flag-status')), 'the refusal');
    page.$('flag-reason').value = 'That step settles more squares.'; submit(); await page.until(() => /Ready/.test(page.text('flag-status')), 'the file'); const file = JSON.parse(text(detail.querySelector('.evidence-file'))); assert.equal(file.label, 'Jagged'); assert.equal(file.report.reason, 'That step settles more squares.'); assert.ok(find(detail, 'Download JSON'));
    page.$('flag-reason').dispatch('input'); assert.equal(text(page.$('flag-review')), '', 'an edit takes the old file away'); assert.deepEqual(page.requests.filter(r => !r.path.startsWith('/api/')), [], 'nothing is sent anywhere but this game');
  } finally { await page.close(); }
});
test('local steps offer no Jagged report, and a Discord view without a verified launch explains itself', async () => {
  const s = site(), page = await s.open(); try {
    await finish(s, page, 2); view(page, 'reports').click(); await page.until(() => /Local rules/.test(page.text('overview-content')), 'the overview'); assert.match(page.text('overview-content'), /No Jev step/);
    scope(page, 'server').click(); await page.until(() => /fresh personal link/.test(page.text('overview-content')), 'the explanation'); scope(page, 'world').click(); await page.until(() => /guest sessions/.test(page.text('overview-content')), 'the world');
    view(page, 'players').click(); await page.until(() => /0 named/.test(page.text('players-content')), 'no named player'); scope(page, 'me').click(); view(page, 'log').click(); await page.until(() => find(page.$('log-content'), 'Inspect'), 'the log'); find(page.$('log-content'), 'Inspect').click();
    await page.until(() => /Report a bad decision/.test(text(page.$('log-detail'))), 'the decision'); assert.match(text(page.$('log-detail')), /cannot be reported as a Jev decision/); assert.equal(find(page.$('log-detail'), 'Review the evidence file'), undefined);
  } finally { await page.close(); }
});
test('the reports answer in words when the server is away', async () => {
  const page = await openPage({ origin: 'http://localhost:3000', send: async () => { throw new TypeError('offline'); } }); try {
    await page.until(() => /local practice board/.test(page.text('notice')), 'offline practice'); view(page, 'reports').click(); await page.until(() => /can’t be reached/.test(page.text('overview-content')), 'the message'); view(page, 'play').click(); assert.equal(page.$('view-play').hidden, false);
  } finally { await page.close(); }
});
