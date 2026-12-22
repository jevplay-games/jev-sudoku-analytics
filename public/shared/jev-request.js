/** What Jev is asked for one move: the board it may see and the single question about the offered candidates. Pure, so the Jev log can rebuild it. */
import { digits,candidateMasks,label } from './sudoku.js';
export function encodeJevState(board,givens,candidates) {
  const rows=a=>Array.from({length:9},(_,i)=>a.slice(i*9,i*9+9).join(''));
  const masks=candidateMasks(board.values,board.eliminated);
  return {rules:{boardSize:9,boxSize:3,objective:'Complete a valid Sudoku grid using few solving actions.'},givens:rows(givens),values:rows(board.values),
    candidateDigits:Object.fromEntries(masks.flatMap((m,i)=>m?[[label(i),digits(m)]]:[])),branchDepth:board.branches.length,
    candidates:candidates.map(a=>({id:a.id,kind:a.kind,cell:a.cell===undefined?null:label(a.cell),digit:a.digit??null,technique:a.proof.technique,proof:a.proof,features:a.features}))};
}
const INSTRUCTIONS='Select the supplied action most likely to reduce remaining Sudoku solving work. Favor productive certified deductions. Avoid unnecessary branching and contradictions. Evaluate only the supplied board and candidate actions.';
export const questionsFor=candidates=>({next_action:{type:'choice',instructions:INSTRUCTIONS,
  criteria:Object.fromEntries(candidates.map(c=>[c.id,{kind:c.kind,cell:c.cell===undefined?null:label(c.cell),digit:c.digit??null,technique:c.proof.technique,features:c.features}]))}});
