import test from 'node:test';
import assert from 'node:assert/strict';
import { environment, client, publishChallenge, KEY } from './helpers.js';
import { issueSession } from '../server/security.js';
import { createMatchState } from '../public/shared/match.js';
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
