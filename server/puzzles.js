// Practice puzzles. Generating a unique-solution puzzle costs several milliseconds of CPU with a heavy tail, which does not fit the
// 10 ms Workers Free budget, so the Worker never runs the generator. It draws a puzzle that scripts/build-pool.js generated and
// verified offline (migrations/0002_practice_pool.sql) and applies a random validity-preserving symmetry transform.
import { one } from './db.js';
import { httpError } from './util.js';
import { transformPuzzle, random } from '../public/shared/puzzle-transform.js';
export { transformPuzzle };
export const PUZZLE_SOURCE = 'pool-transform-v1';
export async function practicePuzzle(env) {
  const count = (await one(env, 'SELECT COUNT(*) AS n FROM puzzle_pool')).n;
  if (!count) throw httpError(503, 'puzzle_pool_empty');
  const row = await one(env, 'SELECT givens,puzzle_hash FROM puzzle_pool ORDER BY id LIMIT 1 OFFSET ?', random(count));
  return { givens: transformPuzzle(row.givens), source: PUZZLE_SOURCE, poolHash: row.puzzle_hash };
}
