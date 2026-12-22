// A random validity-preserving transform of a known puzzle. The server uses it for practice games drawn from its pool, and the browser
// for the one starter board it can offer without a server.
export const random = n => { const limit = Math.floor(0x100000000 / n) * n; for (;;) { const x = crypto.getRandomValues(new Uint32Array(1))[0]; if (x < limit) return x % n; } };
const shuffle = xs => { const a = [...xs]; for (let i = a.length - 1; i > 0; i--) { const j = random(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };
/**
 * Relabel digits, permute rows within bands and bands, permute columns within stacks and stacks, optionally transpose.
 * Each step maps solutions to solutions one-to-one, so a unique-solution puzzle stays a unique-solution puzzle with the
 * same clue count and the same difficulty class.
 */
export function transformPuzzle(givens, pick = random) {
  const source = [...givens].map(Number), digitMap = [0, ...shuffle([1, 2, 3, 4, 5, 6, 7, 8, 9])];
  const order = () => shuffle([0, 1, 2]).flatMap(band => shuffle([0, 1, 2]).map(k => band * 3 + k));
  const rows = order(), cols = order(), transpose = pick(2) === 1, out = [];
  for (let r = 0; r < 9; r++) for (let c = 0; c < 9; c++) {
    const [sr, sc] = transpose ? [cols[c], rows[r]] : [rows[r], cols[c]];
    out.push(digitMap[source[sr * 9 + sc]]);
  }
  return out.join('');
}
/** The first puzzle of the practice pool (migrations/0002_practice_pool.sql), for a first visit while the server is away. */
export const STARTER_PUZZLE = '062000703809000600000706905000050230908001067307690040005004006000009172206103008';
