/**
 * Read side of the Reports view: GET /api/reports/{overview,players,matches,log} and one step's detail and evidence file.
 *
 * Who sees what is decided here, not in the page:
 *  - `me` is the signed-in player or guest session itself. `server` and `channel` need the same verified Discord launch context as the
 *    leaderboards. `world` is open.
 *  - Outside `me`, totals count every finished match without naming anyone. A player is named only when the public leaderboards already name them:
 *    they have at least one server-verified ranked completion in that scope. No Discord id, match id or session key of another player is ever
 *    returned; a player is picked by an opaque reference that works only in the scope it was issued for (security.js playerRefs).
 *  - The per-turn Jev log, its detail and its evidence file are for the match owner only, and only once the match is over.
 *
 * Counting happens in D1 and is bounded, so a request costs the Worker little CPU however long the history is.
 */
import { decisionDetail, jaggedEvidence, linkCalls, turnRow, REASON_MAX } from '../public/shared/jevlog.js';
import { httpError, now } from './util.js';
import { one, all } from './db.js';
import { loadConfig } from './config.js';
import { playerRefs, refScope } from './security.js';
import { authorizeScope } from './reports.js';
import { ownedMatch } from './matches.js';
const DAY = 86400000, PERIODS = { day: DAY, week: 7 * DAY, month: 30 * DAY, quarter: 90 * DAY, all: null };
/**
 * How far back the per-step figures read: the newest finished matches, until either limit is reached. An event can be 10 KB, and D1 serves live
 * games from the same database, so the number of events is what keeps one report from holding everyone else up. Every answer says how many
 * matches it covered.
 */
export const DECISION_MATCHES = 150, LOG_MATCHES = 25, DECISION_EVENTS = 2500;
const PAGE = 25, LOG_PAGE = 50, CACHE_MS = 60000, LEVELS = ['easy', 'normal', 'hard', 'jev'];
const FILTERS = { scope: ['me', 'world', 'server', 'channel'], difficulty: ['all', ...LEVELS], period: ['all', 'day', 'week', 'month', 'quarter'], mode: ['all', 'ranked', 'practice'], outcome: ['all', 'win', 'loss', 'draw', 'void'], opponent: ['all', 'jev', 'local', 'fallback'] };
const pick = (query, key, allowed) => { const v = query.get(key) || allowed[0]; if (!allowed.includes(v)) throw httpError(422, 'invalid_report_filter'); return v; };
export function readFilters(query) {
  const cursor = query.get('cursor') || '0'; if (!/^\d{1,6}$/.test(cursor)) throw httpError(422, 'invalid_cursor');
  const player = query.get('player') || null; if (player && !/^[A-Za-z0-9_-]{70}$/.test(player)) throw httpError(422, 'invalid_player');
  return { ...Object.fromEntries(Object.entries(FILTERS).map(([k, allowed]) => [k, pick(query, k, allowed)])), player, cursor: Number(cursor) };
}
// ---------------------------------------------------------------------------------------------------------------- one row per finished match
const GAME = key => `json_extract(r.summary_json,'$.game.${key}')`, LAST = "json_extract(m.decision_json,'$.source')";
// Every column comes from small stored values; match state and events are not read here. `rival` is who actually opposed the player: a void
// reason replaces the reason recorded earlier, so the source of the opponent's last step decides where the reason does not.
const COLUMNS = `m.id AS id,m.user_id AS user_id,m.owner_hash AS owner_hash,m.challenge_id AS challenge_id,m.revision AS events,r.eligible AS eligible,r.verified_at AS at,r.human_ms AS human_ms,r.jev_ms AS jev_ms,
  json_extract(r.summary_json,'$.dimensions.difficulty') AS difficulty,${GAME('eligibility')} AS eligibility,${GAME('ineligibleReason')} AS reason,${GAME('durationMs')} AS length_ms,${GAME('initialClues')} AS clues,${GAME('initialEmpty')} AS blanks,json_extract(r.summary_json,'$.human.acceptedActions') AS actions,
  CASE WHEN ${GAME('eligibility')}='void' THEN 'void' WHEN r.winner='human' THEN 'win' WHEN r.winner='jev' THEN 'loss' ELSE 'draw' END AS outcome,
  CASE WHEN ${GAME('ineligibleReason')}='local_opponent' OR ${LAST}='heuristic' THEN 'local' WHEN ${GAME('ineligibleReason')} IN ('provider_fallback','request_budget','adapter_error') OR ${LAST}='heuristic_fallback' THEN 'fallback' WHEN ${GAME('eligibility')}!='void' OR ${LAST} IN ('jev','forced') THEN 'jev' ELSE 'unknown' END AS rival`;
/** The `g` table (one row per finished match) for a scope and its filters. Throws 401/403 when the caller may not read that scope. */
async function selection(env, session, f, { named = false } = {}) {
  const at = now(env), scope = ['m.started_at IS NOT NULL'], scopeArgs = [], filters = ['1'], args = []; let context = null;
  if (f.scope === 'me') {
    if (!session) throw httpError(401, 'session_required');
    if (session.user_id) { scope.push('m.user_id=?'); scopeArgs.push(session.user_id); } else { scope.push('m.owner_hash=? AND m.user_id IS NULL'); scopeArgs.push(session.hash); }
  } else {
    context = authorizeScope(session, f.scope, at);
    if (context) { scope.push('m.guild_id=?'); scopeArgs.push(context.guildId); } if (f.scope === 'channel') { scope.push('m.channel_id=?'); scopeArgs.push(context.channelId); }
  }
  // Named players: the ones a leaderboard of this very scope already shows. Their unfinished ranked attempts count too, or a rate would flatter them.
  const known = `SELECT m.user_id FROM results r JOIN matches m ON m.id=r.match_id WHERE ${scope.join(' AND ')} AND r.eligible=1 AND r.human_ms IS NOT NULL`; let person = null;
  if (f.player) {
    if (f.scope === 'me') throw httpError(422, 'invalid_player');
    const id = await (await playerRefs(loadConfig(env).launchKey, refScope(f.scope, context))).open(f.player);
    if (id) person = await one(env, `SELECT id,display_name AS name FROM users WHERE id=? AND id IN (${known})`, id, ...scopeArgs);
    if (!person) throw httpError(404, 'player_not_found');
  }
  if (f.difficulty !== 'all') { filters.push('difficulty=?'); args.push(f.difficulty); }
  if (PERIODS[f.period]) { filters.push('at>=?'); args.push(at - PERIODS[f.period]); }
  if (f.mode !== 'all') filters.push(`eligible=${f.mode === 'ranked' ? 1 : 0}`);
  if (f.outcome !== 'all') { filters.push('outcome=?'); args.push(f.outcome); }
  if (f.opponent !== 'all') { filters.push('rival=?'); args.push(f.opponent); }
  const who = [...scope], whoArgs = [...scopeArgs];
  if (person) { who.push('m.user_id=? AND r.eligible=1'); whoArgs.push(person.id); } else if (named) { who.push(`r.eligible=1 AND m.user_id IN (${known})`); whoArgs.push(...scopeArgs); }
  return { games: `g AS MATERIALIZED (SELECT * FROM (SELECT ${COLUMNS} FROM results r JOIN matches m ON m.id=r.match_id WHERE ${who.join(' AND ')}) WHERE ${filters.join(' AND ')})`, args: [...whoArgs, ...args], person, context };
}
// ------------------------------------------------------------------------------------------------------------------------- SQL building blocks
// Each figure is one small table packed as JSON into a single row, because D1 allows only five terms in a UNION and a query per table would read
// the same matches again each time.
const pack = (columns, from) => `(SELECT json_group_array(json_object(${Object.keys(columns).map(k => `'${k}',${k}`).join(',')})) FROM (SELECT ${Object.entries(columns).map(([k, v]) => `${v} AS ${k}`).join(',')} FROM ${from}))`;
// Nearest-rank percentiles, computed in SQL so the values themselves never have to reach the Worker.
const at = p => `max(CASE WHEN rn=(n*${p}+99)/100 THEN v END)`;
const spread = (value, from) => `(SELECT json_object('count',coalesce(max(n),0),'min',min(v),'max',max(v),'mean',avg(v),'p50',${at(50)},'p90',${at(90)},'p95',${at(95)},'p99',${at(99)}) FROM (SELECT v,row_number() OVER(ORDER BY v) AS rn,count(*) OVER() AS n FROM (SELECT ${value} AS v FROM ${from}) WHERE v IS NOT NULL))`;
const parsed = row => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, JSON.parse(v)]));
const VALID = "outcome!='void'", BAND = v => `min(9,CAST(${v}*10 AS INTEGER))`, UTC_DAY = "date(at/1000,'unixepoch')";
const TALLY = { matches: 'count(*)', voided: "coalesce(sum(outcome='void'),0)", wins: "coalesce(sum(outcome='win'),0)", losses: "coalesce(sum(outcome='loss'),0)", draws: "coalesce(sum(outcome='draw'),0)",
  solves: `count(CASE WHEN ${VALID} THEN human_ms END)`, best: `min(CASE WHEN ${VALID} THEN human_ms END)`, mean: `avg(CASE WHEN ${VALID} THEN human_ms END)` };
const ratio = (n, d) => d ? n / d : null;
/** 95% Wilson interval: what a small number of games can and cannot say about a rate. */
export function wilson(k, n, z = 1.96) { if (!n) return null; const p = k / n, d = 1 + z * z / n, middle = p + z * z / (2 * n), half = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)); return { lower: Math.max(0, (middle - half) / d), upper: Math.min(1, (middle + half) / d) }; }
const record = r => { const completed = r.wins + r.losses + r.draws; return { matches: r.matches, completed, voided: r.voided, wins: r.wins, losses: r.losses, draws: r.draws, winRate: ratio(r.wins, completed), winRateRange: wilson(r.wins, completed), solves: r.solves, solveRate: ratio(r.solves, completed), bestSolveMs: r.best ?? null, meanSolveMs: r.mean ?? null }; };
/** The `d` table: the opponent's recorded steps for the newest matches of `g`, one flat row each. */
const steps = limit => `scoped AS MATERIALIZED (SELECT s.id,s.at,s.difficulty,s.human_ms,s.jev_ms,CASE WHEN s.jev_ms IS NOT NULL THEN json_extract(m.state_json,'$.jev.values') WHEN s.human_ms IS NOT NULL THEN json_extract(m.state_json,'$.human.values') END AS grid FROM
    (SELECT *,row_number() OVER(ORDER BY at DESC,id) AS place,sum(events) OVER(ORDER BY at DESC,id) AS total FROM g) s JOIN matches m ON m.id=s.id WHERE s.place=1 OR s.place<=${limit} AND s.total<=${DECISION_EVENTS}),
  raw AS MATERIALIZED (SELECT s.id AS match_id,s.at,s.difficulty,s.grid,e.sequence AS seq,json_extract(e.event_json,'$.ms') AS atMs,json_extract(e.event_json,'$.action.kind') AS kind,json_extract(e.event_json,'$.action.cell') AS cell,json_extract(e.event_json,'$.action.digit') AS digit,json_extract(e.event_json,'$.action.id') AS actionId,
    json_extract(e.event_json,'$.action.proof.technique') AS technique,json_extract(e.event_json,'$.action.features.previewContradiction') AS contradiction,json_extract(e.event_json,'$.action.features.previewPlacements') AS previewPlacements,json_extract(e.event_json,'$.decision.source') AS source,json_extract(e.event_json,'$.decision.reason') AS reason,
    json_extract(e.event_json,'$.decision.providerChoice') AS choice,json_extract(e.event_json,'$.decision.confidence') AS confidence,json_extract(e.event_json,'$.decision.probabilities') AS odds,json_extract(e.event_json,'$.decision.candidateCount') AS candidates,json_extract(e.event_json,'$.decision.rawCandidateCount') AS rawCandidates,
    json_extract(e.event_json,'$.decision.latencyMs') AS latencyMs,json_extract(e.event_json,'$.decision.attempts') AS attempts,json_extract(e.event_json,'$.decision.preprocessingMs') AS preprocessingMs,json_extract(e.event_json,'$.decision.pacingWaitMs') AS pacingWaitMs,json_extract(e.event_json,'$.decision.inputTokens') AS inputTokens,json_extract(e.event_json,'$.decision.outputTokens') AS outputTokens
    FROM scoped s JOIN match_events e ON e.match_id=s.id WHERE json_extract(e.event_json,'$.type')='jev'),
  d AS MATERIALIZED (SELECT *,row_number() OVER(PARTITION BY match_id ORDER BY seq) AS turn,coalesce(sum(CASE kind WHEN 'assume' THEN 1 WHEN 'backtrack' THEN -1 ELSE 0 END) OVER(PARTITION BY match_id ORDER BY seq ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),0) AS openGuesses,
    CASE WHEN grid IS NULL OR cell IS NULL THEN NULL WHEN kind='eliminate' THEN substr(grid,2+2*cell,1)!=CAST(digit AS TEXT) ELSE substr(grid,2+2*cell,1)=CAST(digit AS TEXT) END AS fits,
    (SELECT value FROM json_each(odds) WHERE key=actionId) AS probability,(SELECT max(value)-min(value) FROM (SELECT value FROM json_each(odds) ORDER BY value DESC LIMIT 2) HAVING count(*)=2) AS margin FROM raw)`;
const WHO = "CASE source WHEN 'heuristic' THEN 'local' WHEN 'heuristic_fallback' THEN 'fallback' ELSE coalesce(source,'unknown') END", JEV = "source='jev'";
// Only a guess can be wrong by itself: every other step is a certified deduction, and is wrong only when it rests on a wrong guess.
const KNOWN = "count(CASE WHEN kind='assume' THEN fits END)", RIGHT = "coalesce(sum(CASE WHEN kind='assume' THEN fits END),0)";
// ------------------------------------------------------------------------------------------------------------------------------------ reports
export async function overview(env, session, query) {
  const f = readFilters(query), sel = await selection(env, session, f), ENDING = `CASE WHEN outcome='void' THEN 'voided' WHEN human_ms IS NOT NULL AND jev_ms IS NOT NULL THEN CASE outcome WHEN 'win' THEN 'both_solved_player_first' WHEN 'loss' THEN 'both_solved_opponent_first' ELSE 'both_solved_same_second' END
    WHEN human_ms IS NOT NULL THEN 'only_player_solved' WHEN jev_ms IS NOT NULL THEN 'only_opponent_solved' WHEN outcome='loss' THEN 'player_gave_up' ELSE 'nobody_solved' END`;
  const [games, jev] = await Promise.all([
    one(env, `WITH ${sel.games} SELECT
      ${pack({ ...TALLY, players: 'count(DISTINCT user_id)', guests: 'count(DISTINCT CASE WHEN user_id IS NULL THEN owner_hash END)', ranked: 'coalesce(sum(eligible),0)', firstAt: 'min(at)', lastAt: 'max(at)' }, 'g')} AS totals,
      ${spread(`CASE WHEN ${VALID} THEN human_ms END`, 'g')} AS solveMs,
      ${pack({ difficulty: 'difficulty', ranked: 'eligible', ...TALLY }, "g GROUP BY 1,2 ORDER BY CASE difficulty WHEN 'easy' THEN 1 WHEN 'normal' THEN 2 WHEN 'hard' THEN 3 ELSE 4 END,2 DESC")} AS groups,
      ${pack({ date: UTC_DAY, ...TALLY }, 'g GROUP BY 1 ORDER BY 1 DESC LIMIT 60')} AS days,
      ${pack({ clues: 'CAST(clues/4 AS INTEGER)*4', ...TALLY }, `g WHERE clues IS NOT NULL GROUP BY 1 ORDER BY 1`)} AS clues,
      ${pack({ ending: ENDING, reason: "CASE WHEN outcome='void' THEN reason END", matches: 'count(*)' }, 'g GROUP BY 1,2 ORDER BY 3 DESC')} AS endings,
      ${pack({ reason: "coalesce(reason,'practice_mode')", matches: 'count(*)' }, `g WHERE NOT eligible GROUP BY 1 ORDER BY 2 DESC LIMIT 20`)} AS unranked,
      ${pack({ matches: 'count(*)', playerSolved: 'count(human_ms)', opponentSolved: 'count(jev_ms)', bothSolved: 'count(human_ms-jev_ms)', playerMeanMs: 'avg(human_ms)', opponentMeanMs: 'avg(jev_ms)', meanGapMs: 'avg(human_ms-jev_ms)', meanLengthMs: 'avg(length_ms)', playerActions: 'avg(CASE WHEN human_ms IS NOT NULL THEN actions END)', editEfficiency: 'avg(CASE WHEN human_ms IS NOT NULL AND blanks>0 THEN blanks*1.0/max(blanks,actions) END)' }, `g WHERE ${VALID}`)} AS race,
      ${pack({ rival: 'rival', ...TALLY }, 'g GROUP BY 1 ORDER BY 2 DESC')} AS rivals`, ...sel.args),
    stepFigures(env, sel)]);
  const g = parsed(games), t = g.totals[0];
  return { scope: f.scope, filters: publicFilters(f), player: sel.person ? { name: sel.person.name } : null, record: record(t), rankedMatches: t.ranked, signedInPlayers: t.players, guestSessions: t.guests, firstAt: t.firstAt, lastAt: t.lastAt, solveTimeMs: g.solveMs,
    groups: g.groups.map(x => ({ difficulty: x.difficulty, ranked: !!x.ranked, ...record(x) })), days: g.days.reverse().map(x => ({ date: x.date, ...record(x) })), clueBands: g.clues.map(x => ({ from: x.clues, to: x.clues + 3, ...record(x) })), rivals: g.rivals.map(x => ({ opponent: x.rival, ...record(x) })),
    endings: g.endings, notRanked: g.unranked, race: g.race[0], jev, coverage: { finishedMatches: t.matches, recordedUntil: 'deleted_by_player' } };
}
const publicFilters = ({ player, ...f }) => ({ ...f, player: !!player });
/** Everything about the opponent's steps, from one read of the event log, plus the provider calls of the same matches. */
async function stepFigures(env, sel) {
  const [row, calls] = await Promise.all([
    one(env, `WITH ${sel.games},${steps(DECISION_MATCHES)} SELECT
      ${pack({ steps: 'count(*)', attempts: 'coalesce(sum(attempts),0)', retries: 'coalesce(sum(max(0,attempts-1)),0)', answers: `coalesce(sum(${JEV} AND choice IS NOT NULL),0)`, played: `coalesce(sum(${JEV} AND choice=actionId),0)`, contradictions: `coalesce(sum(${JEV} AND contradiction),0)` }, 'd')} AS totals,
      ${pack({ matches: 'count(*)', withGrid: 'count(grid)' }, 'scoped')} AS read,
      ${pack({ source: WHO, steps: 'count(*)', guesses: "sum(kind='assume')", knownGuesses: KNOWN, rightGuesses: RIGHT, meanLatencyMs: 'avg(latencyMs)' }, 'd GROUP BY 1 ORDER BY 2 DESC')} AS sources,
      ${pack({ kind: "coalesce(kind,'unknown')", steps: 'count(*)', byJev: `coalesce(sum(${JEV}),0)`, forced: "coalesce(sum(source='forced'),0)" }, 'd GROUP BY 1 ORDER BY 2 DESC')} AS kinds,
      ${pack({ technique: "coalesce(technique,'unknown')", steps: 'count(*)', byJev: `coalesce(sum(${JEV}),0)`, meanConfidence: `avg(CASE WHEN ${JEV} THEN confidence END)` }, 'd GROUP BY 1 ORDER BY 2 DESC')} AS techniques,
      ${pack({ code: 'reason', steps: 'count(*)' }, "d WHERE source='heuristic_fallback' AND reason IS NOT NULL GROUP BY 1 ORDER BY 2 DESC")} AS fallbacks,
      ${pack({ band: BAND('confidence'), answers: 'count(*)', played: 'sum(choice IS actionId)', guesses: "sum(kind='assume')", knownGuesses: KNOWN, rightGuesses: RIGHT }, `d WHERE ${JEV} AND confidence IS NOT NULL GROUP BY 1 ORDER BY 1`)} AS confidenceBands,
      ${pack({ date: UTC_DAY, steps: 'count(*)', byJev: `coalesce(sum(${JEV}),0)`, meanLatencyMs: `avg(CASE WHEN ${JEV} THEN latencyMs END)`, meanConfidence: `avg(CASE WHEN ${JEV} THEN confidence END)`, fallbacks: "sum(source='heuristic_fallback')" }, 'd GROUP BY 1 ORDER BY 1')} AS byDay,
      ${pack({ difficulty: 'difficulty', steps: 'count(*)', byJev: `coalesce(sum(${JEV}),0)`, fallbacks: "sum(source='heuristic_fallback')", guesses: "sum(kind='assume')", undone: "sum(kind='backtrack')", knownGuesses: KNOWN, rightGuesses: RIGHT, meanCandidates: 'avg(candidates)', meanLatencyMs: `avg(CASE WHEN ${JEV} THEN latencyMs END)`, meanConfidence: `avg(CASE WHEN ${JEV} THEN confidence END)` }, 'd GROUP BY 1 ORDER BY 1')} AS byDifficulty,
      ${spread('latencyMs', `d WHERE ${JEV}`)} AS latencyMs,${spread('confidence', `d WHERE ${JEV}`)} AS confidence,${spread('margin', `d WHERE ${JEV}`)} AS margin,${spread('candidates', `d WHERE ${JEV}`)} AS candidates,${spread('preprocessingMs', 'd')} AS preprocessingMs`, ...sel.args),
    one(env, `WITH ${sel.games},recent AS (SELECT id FROM (SELECT id,row_number() OVER(ORDER BY at DESC,id) AS place,sum(events) OVER(ORDER BY at DESC,id) AS total FROM g) WHERE place=1 OR place<=${DECISION_MATCHES} AND total<=${DECISION_EVENTS}),
      c AS MATERIALIZED (SELECT json_extract(t.properties_json,'$.outcome') AS outcome,json_extract(t.properties_json,'$.latencyMs') AS latencyMs,json_extract(t.properties_json,'$.inputTokens') AS inputTokens,json_extract(t.properties_json,'$.outputTokens') AS outputTokens FROM recent JOIN telemetry t ON t.match_id=recent.id WHERE t.trust='server' AND t.name='jev_request_finished') SELECT
      ${pack({ calls: 'count(*)', failed: "coalesce(sum(outcome!='ok'),0)", inputTokens: 'coalesce(sum(inputTokens),0)', outputTokens: 'coalesce(sum(outputTokens),0)', withoutUsage: 'coalesce(sum(inputTokens IS NULL),0)' }, 'c')} AS totals,${pack({ outcome: 'outcome', calls: 'count(*)', meanLatencyMs: 'avg(latencyMs)' }, 'c GROUP BY 1 ORDER BY 2 DESC')} AS outcomes,${spread('latencyMs', 'c')} AS latencyMs`, ...sel.args)]);
  const { totals: [{ answers, played, ...totals }], read: [read], confidenceBands, ...rest } = parsed(row), c = parsed(calls);
  return { ...totals, matchesRead: read.matches, matchesWithFinishedGrid: read.withGrid, matchLimit: DECISION_MATCHES, stepLimit: DECISION_EVENTS, agreement: { answers, played, rate: ratio(played, answers) }, ...rest,
    confidenceBands: confidenceBands.map(({ band, ...b }) => ({ from: band / 10, to: (band + 1) / 10, ...b })), calls: { ...c.totals[0], outcomes: c.outcomes, latencyMs: c.latencyMs } };
}
export async function players(env, session, query) {
  const f = { ...readFilters(query), player: null }, sel = await selection(env, session, f, { named: true }), rest = await selection(env, session, f), from = `g WHERE ${VALID}`;
  const [total, rows, everyone] = await Promise.all([
    one(env, `WITH ${sel.games} SELECT count(DISTINCT user_id) AS n FROM ${from}`, ...sel.args),
    all(env, `WITH ${sel.games} SELECT t.*,u.display_name AS name FROM (SELECT user_id AS id,max(at) AS lastAt,count(DISTINCT ${UTC_DAY}) AS days,${Object.entries(TALLY).map(([k, v]) => `${v} AS ${k}`).join(',')} FROM ${from} GROUP BY user_id ORDER BY count(*) DESC,sum(outcome='win') DESC,user_id LIMIT ${PAGE} OFFSET ?) t JOIN users u ON u.id=t.id ORDER BY t.matches DESC,t.wins DESC,t.id`, ...sel.args, f.cursor),
    one(env, `WITH ${rest.games} SELECT count(*) AS matches,coalesce(sum(user_id IS NULL),0) AS guest FROM g`, ...rest.args)]);
  const named = await one(env, `WITH ${sel.games} SELECT count(*) AS n FROM ${from}`, ...sel.args), refs = f.scope === 'me' ? null : await playerRefs(loadConfig(env).launchKey, refScope(f.scope, sel.context)), sealed = refs ? await Promise.all(rows.map(r => refs.seal(r.id))) : [];
  return { scope: f.scope, filters: publicFilters(f), total: total.n, players: rows.map((r, i) => ({ ref: sealed[i] ?? null, name: r.name, you: r.id === session?.user_id, daysPlayed: r.days, lastAt: r.lastAt, ...record(r) })), unnamed: { matches: everyone.matches - named.n, guestMatches: everyone.guest }, nextCursor: f.cursor + PAGE < total.n ? String(f.cursor + PAGE) : null };
}
const SORTS = { newest: 'at DESC,g.id', oldest: 'at,g.id', fastest: 'human_ms IS NULL,human_ms,g.id', longest: 'length_ms DESC,g.id' };
export async function matches(env, session, query) {
  const f = readFilters(query), sort = pick(query, 'sort', Object.keys(SORTS)), mine = f.scope === 'me', sel = await selection(env, session, f, { named: !mine });
  const rows = await all(env, `WITH ${sel.games} SELECT g.*,u.display_name AS name,count(*) OVER() AS total FROM g LEFT JOIN users u ON u.id=g.user_id ORDER BY ${SORTS[sort]} LIMIT ${PAGE} OFFSET ?`, ...sel.args, f.cursor), total = rows[0]?.total ?? 0;
  return { scope: f.scope, filters: publicFilters(f), sort, player: sel.person ? { name: sel.person.name } : null, total, nextCursor: f.cursor + rows.length < total ? String(f.cursor + rows.length) : null, matches: rows.map(r => {
    const yours = !!session && (r.user_id ? r.user_id === session.user_id : r.owner_hash === session.hash);
    const shown = { finishedAt: r.at, difficulty: r.difficulty, ranked: !!r.eligible, outcome: r.outcome, solveMs: r.human_ms, opponentSolveMs: r.jev_ms, lengthMs: r.length_ms, clues: r.clues, opponent: r.rival, yours, name: mine ? null : r.name };
    // The id opens the report and the log, both owner-only, so it is given to the owner alone.
    return yours ? { ...shown, id: r.id, reason: r.eligible ? null : r.reason ?? 'practice_mode', actions: r.actions } : shown;
  }) };
}
const ISSUES = { all: '1', wrong_guess: `${JEV} AND kind='assume' AND fits=0`, guess: "kind='assume'", contradiction: `${JEV} AND contradiction`, override: `${JEV} AND choice!=actionId`, low_confidence: `${JEV} AND confidence<0.5`, retry: 'attempts>1', error: "source='heuristic_fallback' AND reason IS NOT NULL" };
const LOG_SOURCES = { all: '1', jev: JEV, forced: "source='forced'", local: "source='heuristic'", fallback: "source='heuristic_fallback'" };
export async function log(env, session, query) {
  const id = query.get('match') || null, f = id ? { scope: 'me', difficulty: 'all', period: 'all', mode: 'all', outcome: 'all', opponent: 'all', player: null, cursor: readFilters(query).cursor } : { ...readFilters(query), scope: 'me', player: null }, issue = pick(query, 'issue', Object.keys(ISSUES)), source = pick(query, 'source', Object.keys(LOG_SOURCES));
  if (id) await finished(env, session, id);
  const sel = await selection(env, session, f), games = id ? `${sel.games.slice(0, -1)} AND id=?)` : sel.games, args = id ? [...sel.args, id] : sel.args;
  // The best preview on offer needs every recorded candidate, so it is read for the rows of this page only.
  const rows = await all(env, `WITH ${games},${steps(id ? 1 : LOG_MATCHES)},page AS MATERIALIZED (SELECT *,count(*) OVER() AS total FROM d WHERE (${ISSUES[issue]}) AND (${LOG_SOURCES[source]}) ORDER BY at DESC,match_id,seq LIMIT ${LOG_PAGE} OFFSET ?)
    SELECT page.*,(SELECT max(json_extract(c.value,'$.features.previewPlacements')) FROM match_events e,json_each(e.event_json,'$.decision.candidateEvidence') c WHERE e.match_id=page.match_id AND e.sequence=page.seq) AS bestPreviewPlacements FROM page ORDER BY at DESC,match_id,seq`, ...args, f.cursor), total = rows[0]?.total ?? 0;
  return { match: id, issue, source, filters: publicFilters(f), total, matchLimit: id ? 1 : LOG_MATCHES, turns: rows.map(r => ({ match: r.match_id, finishedAt: r.at, ...turnRow(r) })), nextCursor: f.cursor + rows.length < total ? String(f.cursor + rows.length) : null };
}
async function finished(env, session, id) {
  if (!session) throw httpError(401, 'session_required');
  const row = await ownedMatch(env, id, session); if (row.state.phase !== 'finished') throw httpError(409, 'log_available_after_match');
  return row;
}
export async function turnDetail(env, session, id, seq) {
  const row = await finished(env, session, id), stored = await one(env, 'SELECT event_json FROM match_events WHERE match_id=? AND sequence=?', id, seq), event = stored ? JSON.parse(stored.event_json) : null;
  if (event?.type !== 'jev') throw httpError(404, 'decision_not_found');
  const [list, calls, challenge, res] = await Promise.all([
    all(env, "SELECT sequence AS seq,json_extract(event_json,'$.action.kind') AS kind,json_extract(event_json,'$.action.cell') AS cell,json_extract(event_json,'$.action.digit') AS digit,json_extract(event_json,'$.decision.source') AS source,json_extract(event_json,'$.decision.attempts') AS attempts,json_extract(event_json,'$.decision.candidateCount') AS candidates,json_extract(event_json,'$.decision.latencyMs') AS latencyMs,json_extract(event_json,'$.decision.inputTokens') AS inputTokens,json_extract(event_json,'$.decision.outputTokens') AS outputTokens FROM match_events WHERE match_id=? AND json_extract(event_json,'$.type')='jev' ORDER BY sequence", id),
    all(env, "SELECT json_extract(properties_json,'$.retry') AS retry,json_extract(properties_json,'$.outcome') AS outcome,json_extract(properties_json,'$.status') AS status,json_extract(properties_json,'$.latencyMs') AS latencyMs,json_extract(properties_json,'$.inputTokens') AS inputTokens,json_extract(properties_json,'$.outputTokens') AS outputTokens,json_extract(properties_json,'$.candidates') AS candidates FROM telemetry WHERE match_id=? AND trust='server' AND name='jev_request_finished' ORDER BY id", id),
    row.challenge_id ? one(env, 'SELECT utc_date FROM challenges WHERE id=?', row.challenge_id) : null, one(env, 'SELECT winner FROM results WHERE match_id=?', id)]);
  const s = row.state, dayEnds = challenge ? Date.parse(`${challenge.utc_date}T00:00:00Z`) + DAY : 0, solution = s.jev.finishMs !== null ? s.jev.values : s.human.finishMs !== null ? s.human.values : null;
  return decisionDetail({ event, givens: s.givens, config: s.config, steps: list, index: list.findIndex(x => x.seq === seq), solution, calls: linkCalls(list, calls).get(seq) ?? null,
    result: { outcome: s.eligibility === 'void' ? 'void' : { human: 'win', jev: 'loss', draw: 'draw' }[res?.winner ?? s.outcome], playerSolved: s.human.finishMs !== null, opponentSolved: s.jev.finishMs !== null }, heldUntil: dayEnds > now(env) ? dayEnds : null });
}
/** Builds the evidence file and returns it to the player. Nothing is stored and nothing is sent anywhere. */
export async function evidence(env, session, id, seq, body) {
  if (Object.keys(body).some(k => !['expectedMove', 'reason'].includes(k))) throw httpError(422, 'unknown_request_field');
  if (typeof body.expectedMove !== 'string' || body.expectedMove.length > 40) throw httpError(422, 'expected_step_not_available');
  if (typeof body.reason !== 'string' || body.reason.length > REASON_MAX * 2) throw httpError(422, 'reason_required');
  const detail = await turnDetail(env, session, id, seq), user = session.user_id ? await one(env, 'SELECT display_name FROM users WHERE id=?', session.user_id) : null;
  return jaggedEvidence(detail, { expected: body.expectedMove, reason: body.reason, names: user ? [user.display_name] : [], generatedAt: now(env) });
}
// Shared scopes are the same for everyone allowed to read them, so an isolate keeps an overview for a minute. `me` is never cached.
const cache = new WeakMap();
export async function cachedOverview(env, session, query) {
  const f = readFilters(query); if (f.scope === 'me') return overview(env, session, query);
  const at = now(env), context = authorizeScope(session, f.scope, at), name = [f.scope, context?.guildId, f.scope === 'channel' ? context?.channelId : '', ...Object.keys(FILTERS).map(k => f[k]), f.player].join('|');
  if (!cache.has(env.DB)) cache.set(env.DB, new Map());
  const entries = cache.get(env.DB), hit = entries.get(name); if (hit && hit.until > at) return hit.value;
  const value = await overview(env, session, query); if (entries.size >= 100) entries.clear(); entries.set(name, { until: at + CACHE_MS, value }); return value;
}
