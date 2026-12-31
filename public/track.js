// Events for Google Tag Manager. Without the loader (site-tags.js) there is no dataLayer and nothing here does anything.
// Never pass names, Discord ids, match ids, digits, puzzles or tokens. The event plan is in docs/GOOGLE-ANALYTICS.md.
const TAG_KEYS=['game_name','opponent','difficulty','ranked','result','method','content_type','content_id','export_format','results_count'];
/** Data layer values persist between pushes, so every push sets every key. */
export function track(event,params={}){
  const values={game_name:'sudoku',...params};
  globalThis.dataLayer?.push({event,...Object.fromEntries(TAG_KEYS.map(key=>[key,values[key]]))});
}
/* The same match can be open in two tabs. The last report is noted in this browser, so the second tab does not repeat it. */
function counted(id,what){
  try{const last=localStorage.getItem('jev-counted');if(last===`${id} ${what}`||last===`${id} finish`)return true;localStorage.setItem('jev-counted',`${id} ${what}`);}catch{/* Storage is optional. */}
  return false;
}
let seen={};
/** Called on every render with the state the server, or the local race named by `localId`, has confirmed. A match is only a baseline
    when first seen, so a reload repeats nothing. A page load may put up a board but never starts a server race; a local race runs from
    the page load, so it counts from the player's first digit. A match that never started has no finish. */
export function trackMatch(match,localId=null){
  if(!match||match.id==='replay'||!globalThis.dataLayer)return;
  const id=localId??match.id,ended=match.phase==='finished',started=localId?match.human.revision>0:match.phase!=='ready';
  if(id!==seen.id)seen={id,started,ended};
  // How the match was opened: a fallback or a reveal makes it practice later, but its start and finish must agree.
  const game={opponent:match.opponent==='Local heuristic'?'local':'jev',difficulty:match.config.difficulty,ranked:match.config.mode==='ranked'};
  if(started&&!ended&&!seen.started){seen.started=true;if(localId||!counted(id,'start'))track('game_start',game);}
  if(!ended||seen.ended)return;
  seen.ended=true;if(!seen.started)return;
  const result=match.eligibility==='void'?'no_contest':match.human?.forfeited?'resigned':{human:'win',jev:'loss'}[match.outcome]??'draw';
  if(localId||!counted(id,'finish'))track('game_finish',{...game,result});
}
/* Sign-in leaves the page, so the click is remembered for this tab and counted once the server names a user. */
const TAG_LOGIN='jev-login-started';
export function loginStarted(){if(globalThis.dataLayer)try{sessionStorage.setItem(TAG_LOGIN,'1');}catch{/* The sign-in is not counted. */}}
export function loginSettled(signedIn){
  if(!globalThis.dataLayer)return;
  try{if(!sessionStorage.getItem(TAG_LOGIN))return;sessionStorage.removeItem(TAG_LOGIN);}catch{return;}
  if(signedIn)track('login',{method:'Discord'});
}
export const trackReport=section=>track('select_content',{content_type:'report',content_id:section});
/** Only the file type: the names contain match ids. */
export const trackExport=name=>track('export_data',{export_format:name.split('.').pop()});
