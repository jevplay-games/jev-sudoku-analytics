/**
 * The record, player, match and Jev log tabs of the Reports view. It only reads /api/reports/* and draws what comes back; who may see what is
 * decided by the server. The board, its race and its polling belong to game.js and carry on untouched.
 */
import { stepText,REASON_MAX } from '/shared/jevlog.js';
import { time } from '/analytics-ui.js';
const $=id=>document.getElementById(id);
const el=(tag,cls,...children)=>{const n=document.createElement(tag);if(cls)n.className=cls;n.append(...children.filter(c=>c!==null&&c!==undefined).map(c=>c instanceof Node?c:String(c)));return n;};
const num=(v,digits=0)=>typeof v==='number'&&Number.isFinite(v)?v.toLocaleString(undefined,{maximumFractionDigits:digits}):'—';
const pct=(v,digits=0)=>typeof v==='number'&&Number.isFinite(v)?`${num(v*100,digits)}%`:'—';
const ms=v=>typeof v!=='number'||!Number.isFinite(v)?'—':v<1000?`${num(v)} ms`:`${num(v/1000,1)} s`;
const day=v=>v?new Date(v).toLocaleDateString():'—',when=v=>v?new Date(v).toLocaleString():'—',words=v=>v?String(v).replaceAll('_',' '):'—';
const LEVEL={easy:'Easy',normal:'Normal',hard:'Hard',jev:'Jev'},RESULT={win:'You won',loss:'You lost',draw:'Draw',void:'Voided'},THEIRS={win:'Won',loss:'Lost',draw:'Draw',void:'Voided'};
const WHO={jev:'Jev',forced:'Forced · only one step',local:'Local rules',fallback:'Local rules after Jev dropped out',unknown:'Not recorded'},RIVAL={jev:'Jev',local:'Local rules',fallback:'Jev, then local rules',unknown:'Not known'};
const KIND={place:'Placed a digit',eliminate:'Ruled out a digit',assume:'Guessed a digit',backtrack:'Undid a guess',unknown:'Not recorded'};
const ENDING={both_solved_player_first:'Both solved it, player first',both_solved_opponent_first:'Both solved it, opponent first',both_solved_same_second:'Both solved it in the same second',only_player_solved:'Only the player solved it',only_opponent_solved:'Only the opponent solved it',player_gave_up:'Player gave up before anyone solved it',nobody_solved:'Time ran out with no solution',voided:'Voided'};
function table(headers,rows,empty='Nothing recorded for this selection yet.'){
  if(!rows.length)return el('p','empty-state jv-empty',empty);
  const head=el('tr',null,...headers.map(h=>{const th=el('th',null,h);th.setAttribute('scope','col');return th;})),t=el('table',null,el('thead',null,head),el('tbody',null,...rows.map(r=>el('tr',null,...r.map(c=>el('td',null,c??'—'))))));
  const box=el('div','table-scroll',t);box.tabIndex=0;box.setAttribute('role','region');box.setAttribute('aria-label',headers.filter(Boolean).join(', '));return box;
}
const cards=items=>el('div','kpi-grid',...items.map(([label,value,note])=>el('div','kpi',el('div','kpi-label',label),el('div','kpi-value',value),el('div','kpi-note',note??''))));
const section=(title,note,...children)=>el('section','report-block',el('h3',null,title),note?el('p','muted',note):null,...children);
const button=(label,cls,onclick)=>{const b=el('button',cls,label);b.setAttribute('type','button');b.addEventListener('click',onclick);return b;};
const labelled=(text,label,fn)=>{const b=button(text,'jv-link-btn',fn);b.setAttribute('aria-label',label);return b;};
const range=r=>r.winRateRange?`likely ${pct(r.winRateRange.lower)} to ${pct(r.winRateRange.upper)}`:'';
const of=(n,total)=>`${num(n)} of ${num(total)}`;
const svg=(tag,attrs,...children)=>{const n=document.createElementNS('http://www.w3.org/2000/svg',tag);for(const[k,v]of Object.entries(attrs))n.setAttribute(k,String(v));n.append(...children);return n;};
/** Results per day as stacked bars. Colour is backed by the order of the stack, the legend, a title on each day and the table under it. */
function trend(days){
  const W=640,H=190,left=30,bottom=26,top=8,max=Math.max(1,...days.map(d=>d.completed)),slot=(W-left-6)/days.length,width=Math.max(3,Math.min(26,slot-4)),y=v=>(H-bottom-top)*v/max;
  const chart=svg('svg',{viewBox:`0 0 ${W} ${H}`,role:'img','aria-label':`Finished matches per day, ${days[0].date} to ${days.at(-1).date}. The table below has every value.`,class:'trend'});
  for(const v of new Set([0,Math.round(max/2),max])){const line=H-bottom-y(v);chart.append(svg('line',{x1:left,x2:W-4,y1:line,y2:line,class:'trend-grid'}),svg('text',{x:left-6,y:line+4,'text-anchor':'end',class:'trend-text'},String(v)));}
  days.forEach((d,i)=>{const g=svg('g',{},svg('title',{},`${d.date}: ${d.wins} won, ${d.draws} drawn, ${d.losses} lost`)),x=left+slot*i+(slot-width)/2;let base=H-bottom;
    g.append(svg('rect',{x:left+slot*i,y:top,width:slot,height:H-bottom-top,class:'trend-hit'}));
    for(const[key,cls]of[['wins','is-win'],['draws','is-draw'],['losses','is-loss']])if(d[key]){const h=y(d[key]);g.append(svg('rect',{x,y:base-h,width,height:Math.max(1,h-2),class:`trend-bar ${cls}`}));base-=h;}
    if(i===0||i===days.length-1||days.length>8&&i===Math.floor(days.length/2))g.append(svg('text',{x:x+width/2,y:H-8,'text-anchor':i===0?'start':i===days.length-1?'end':'middle',class:'trend-text'},d.date.slice(5)));
    chart.append(g);});
  return el('div','trend-box',chart,el('div','trend-legend',el('span','is-win','Won'),el('span','is-draw','Drawn'),el('span','is-loss','Lost')));
}
const RECORD=['Counted','W / L / D','Win rate','Solved','Best solve','Average solve'];
const recordRow=r=>[num(r.completed),`${r.wins} / ${r.losses} / ${r.draws}`,`${pct(r.winRate)}${r.completed?` (${range(r)})`:''}`,of(r.solves,r.completed),time(r.bestSolveMs),time(r.meanSolveMs)];
const guessed=x=>x.knownGuesses?`${of(x.rightGuesses,x.knownGuesses)} right`:'—';
function drawOverview(box,o,{onPlayer}){
  const r=o.record,j=o.jev,g=o.race,mine=o.scope==='me',people=mine?null:`${num(o.signedInPlayers)} signed-in players and ${num(o.guestSessions)} guest sessions`;
  const clear=o.player?el('p','report-note',`Verified ranked results of ${o.player.name}. `,button('Show everyone','jv-link-btn',()=>onPlayer(null))):null;
  if(!r.matches){box.replaceChildren(...[clear,el('p','empty-state jv-empty',mine?'No finished matches fit these filters yet. A match appears here as soon as it ends.':'No finished matches fit these filters yet.')].filter(Boolean));return;}
  const jev=j.sources.find(s=>s.source==='jev'),known=j.sources.reduce((n,s)=>n+s.knownGuesses,0);
  box.replaceChildren(...[clear,
    cards([['Finished matches',num(r.matches),r.voided?`${num(r.voided)} voided, left out of rates`:people],['Won / lost / drawn',`${r.wins} / ${r.losses} / ${r.draws}`,`${num(r.completed)} matches count`],['Win rate',pct(r.winRate),r.completed?`${of(r.wins,r.completed)} · ${range(r)}`:'No counted match'],['Puzzles solved',num(r.solves),`${pct(r.solveRate)} of ${num(r.completed)}`],['Best solve',time(r.bestSolveMs),`${num(o.solveTimeMs.count)} solve times`],['Median solve',time(o.solveTimeMs.p50),o.solveTimeMs.count?`90% within ${time(o.solveTimeMs.p90)}`:'No solve yet']]),
    people&&r.voided?el('p','muted',people):null,
    section('Results by day',`UTC days with at least one finished match, up to the latest 60. ${day(o.firstAt)} to ${day(o.lastAt)}.`,trend(o.days),el('details',null,el('summary',null,'Results by day as a table'),table(['Day',...RECORD],[...o.days].reverse().map(d=>[d.date,...recordRow(d)])))),
    section('By opponent level and mode','Every puzzle is different, so times across puzzles describe and do not rank.',table(['Opponent level','Mode',...RECORD],o.groups.map(x=>[LEVEL[x.difficulty]??x.difficulty,x.ranked?'Verified ranked':'Practice',...recordRow(x)]))),
    section('By who played against '+(mine?'you':'the player'),null,table(['Opponent',...RECORD],o.rivals.map(x=>[RIVAL[x.opponent]??x.opponent,...recordRow(x)]))),
    section('By number of starting clues',null,table(['Clues',...RECORD],o.clueBands.map(x=>[`${x.from} to ${x.to}`,...recordRow(x)]))),
    section('How the races went',`${num(g.matches)} counted matches.`,table(['Measure',mine?'You':'Players','Opponent'],[['Solved the puzzle',of(g.playerSolved,g.matches),of(g.opponentSolved,g.matches)],['Average time to solve',time(g.playerMeanMs),time(g.opponentMeanMs)]]),
      el('p','muted',`${g.bothSolved?`When both solved it (${num(g.bothSolved)}), the player finished ${time(Math.abs(g.meanGapMs))} ${g.meanGapMs>0?'after':'before'} the opponent on average. `:''}Average match length ${time(g.meanLengthMs)}. ${g.playerSolved?`A solved puzzle took ${num(g.playerActions,1)} entries on average, ${pct(g.editEfficiency)} of them needed.`:''}`)),
    el('div','report-columns',section('How matches ended',null,table(['Ending','Matches'],o.endings.map(e=>[`${ENDING[e.ending]??words(e.ending)}${e.reason?`: ${words(e.reason)}`:''}`,num(e.matches)]))),section('Why matches were not ranked',null,table(['Reason','Matches'],o.notRanked.map(e=>[words(e.reason),num(e.matches)]),'Every match here was ranked.'))),
    el('h2','report-heading','Opponent decisions'),el('p','muted',`Read from the step records of the latest ${num(j.matchesRead)} finished matches in this selection. Older ones are left out of this part to keep the game fast.`),
    ...(j.steps?[cards([['Steps by Jev',num(jev?.steps??0),`of ${num(j.steps)} opponent steps`],['Jev’s guesses',num(jev?.guesses??0),jev?.knownGuesses?`${of(jev.rightGuesses,jev.knownGuesses)} matched the finished grid`:'None with a known answer'],['Median decision time',ms(j.latencyMs.p50),j.latencyMs.count?`95% within ${ms(j.latencyMs.p95)} · ${num(j.latencyMs.count)} steps`:'No Jev step'],['Median confidence',pct(j.confidence.p50),`${num(j.confidence.count)} answers · not accuracy`],['Calls and retries',`${num(j.calls.calls)} / ${num(j.retries)}`,`${num(j.calls.failed)} calls failed`],['Tokens in / out',`${num(j.calls.inputTokens)} / ${num(j.calls.outputTokens)}`,j.calls.withoutUsage?`${num(j.calls.withoutUsage)} calls gave no count`:'Reported by the model service']]),
      section('Who decided each step','Forced and local steps are the game’s own. They say nothing about Jev.',table(['Decided by','Steps','Guesses','Guesses checked','Average time'],j.sources.map(s=>[WHO[s.source]??s.source,num(s.steps),num(s.guesses),guessed(s),ms(s.meanLatencyMs)]))),
      section('Were the guesses right?',`Every step but a guess is a certified deduction, so a guess is the one step that can be wrong by itself. ${num(known)} guesses could be checked, because someone finished the grid in ${of(j.matchesWithFinishedGrid,j.matchesRead)} matches.`,table(['Jev’s confidence','Answers','Jev’s pick was played','Guesses','Guesses checked'],j.confidenceBands.map(x=>[`${pct(x.from)} to ${pct(x.to)}`,num(x.answers),of(x.played,x.answers),num(x.guesses),guessed(x)]),'No Jev confidence was recorded.'),
        el('p','muted',`Confidence is how concentrated the answer was. It is not the chance that a step is right. In ${of(j.contradictions,jev?.steps??0)} Jev steps, the short look-ahead Jev was given already showed a contradiction.`)),
      el('div','report-columns',section('What the steps were',null,table(['Step','Steps','By Jev','Forced'],j.kinds.map(k=>[KIND[k.kind]??k.kind,num(k.steps),num(k.byJev),num(k.forced)]))),section('Techniques used',null,table(['Technique','Steps','By Jev','Average confidence'],j.techniques.map(t=>[words(t.technique),num(t.steps),num(t.byJev),pct(t.meanConfidence)])))),
      section('Decisions by opponent level',null,table(['Level','Steps','By Jev','Guesses','Guesses checked','Undone','Average choices offered','Average Jev time','Average confidence','Fallbacks'],j.byDifficulty.map(x=>[LEVEL[x.difficulty]??x.difficulty,num(x.steps),num(x.byJev),num(x.guesses),guessed(x),num(x.undone),num(x.meanCandidates,1),ms(x.meanLatencyMs),pct(x.meanConfidence),num(x.fallbacks)]))),
      el('div','report-columns',section('Calls to Jev',`Median ${ms(j.calls.latencyMs.p50)}, 95% within ${ms(j.calls.latencyMs.p95)}, slowest ${ms(j.calls.latencyMs.max)}. A call can belong to a step that was never played.`,table(['Outcome','Calls','Average time'],j.calls.outcomes.map(x=>[x.outcome==='ok'?'Usable answer':words(x.outcome),num(x.calls),ms(x.meanLatencyMs)]),'No call was made.')),section('Why Jev dropped out','After a failed step, the local rules play the rest of that match.',table(['Recorded cause','Steps'],j.fallbacks.map(e=>[words(e.code),num(e.steps)]),'Jev never dropped out.'))),
      section('Spread of Jev’s answers',null,table(['Measure','Count','Median','90%','95%','99%','Highest'],[['Decision time',j.latencyMs,ms],['Confidence',j.confidence,pct],['Lead over the second choice',j.margin,pct],['Choices offered',j.candidates,num]].map(([label,s,f])=>[label,num(s.count),f(s.p50),f(s.p90),f(s.p95),f(s.p99),f(s.max)]))),
      el('details',null,el('summary',null,'Decisions by day'),table(['Day','Steps','By Jev','Average Jev time','Average confidence','Fallbacks'],[...j.byDay].reverse().map(x=>[x.date,num(x.steps),num(x.byJev),ms(x.meanLatencyMs),pct(x.meanConfidence),num(x.fallbacks)])))]
      :[el('p','empty-state jv-empty','The opponent took no step in this selection.')])].filter(Boolean));
}
export function createReports({api,download,friendly,openMatch,openTab,identity,ready,onRefused}){
  const state={filters:{scope:'me',period:'all',difficulty:'all',opponent:'all',mode:'all',outcome:'all'},player:null,tab:'overview',match:null,cursor:{},log:{source:'all',issue:'all'},sort:'newest',turn:null};let run=0;
  const params=(extra={})=>{const p={...state.filters,...extra};if(state.player&&p.scope!=='me')p.player=state.player;return new URLSearchParams(Object.entries(p).filter(([,v])=>v&&v!=='all'));};
  const LOADERS={overview:['overview-content',()=>`/api/reports/overview?${params()}`,(box,d)=>drawOverview(box,d,{onPlayer:choosePlayer})],players:['players-content',()=>`/api/reports/players?${params({cursor:state.cursor.players})}`,drawPlayers],
    matches:['matches-content',()=>`/api/reports/matches?${params({sort:state.sort,cursor:state.cursor.matches})}`,drawMatches],log:['log-content',()=>`/api/reports/log?${params({scope:'me',match:state.match,...state.log,cursor:state.cursor.log})}`,drawLog]};
  /** Empties every panel that shows the chosen scope, open or not, and drops answers still on their way. Rows of one server never wait behind another view. */
  function clear(){run++;for(const id of['overview-content','players-content','matches-content']){$(id).replaceChildren();$(id).setAttribute('aria-busy','false');}}
  /** Draws one tab from the server. A slower, older answer never overwrites a newer one. */
  async function load(tab=state.tab){
    const loader=LOADERS[tab];if(!loader)return;const box=$(loader[0]);if(state.filters.scope!=='me'&&tab!=='log')clear();const mine=++run;box.setAttribute('aria-busy','true');if(!box.childNodes.length)box.replaceChildren(el('p','muted','Loading…'));
    try{await ready();const data=await api(loader[1]());if(mine===run)loader[2](box,data);}
    catch(e){if(mine===run){if([401,403].includes(e.status)){clear();onRefused();}box.replaceChildren(el('p','empty-state jv-empty',problem(e)),button('Try again','small',()=>load(tab)));}}
    finally{box.setAttribute('aria-busy','false');}
  }
  const problem=e=>!e.status||e.status>=500?'Reports come from the server, and it can’t be reached right now. Your game is not affected.':friendly(e);
  const pager=(tab,data)=>{const from=Number(state.cursor[tab]||0);return from||data.nextCursor?el('div','export-actions',from?button('First page','small',()=>{state.cursor[tab]=null;load(tab);}):null,data.nextCursor?button('Next page','small',()=>{state.cursor[tab]=data.nextCursor;load(tab);}):null):null;};
  const put=(box,...nodes)=>box.replaceChildren(...nodes.filter(Boolean));
  function drawPlayers(box,d){
    put(box,el('p','muted',d.scope==='me'?'Your own verified ranked results. Choose World or a Discord view to compare players.':'Players are named once they are on a leaderboard. All their verified ranked attempts count here, solved or not.'),
      table(['Player',...RECORD,'Days played','Last played',''],d.players.map(p=>[p.you?`${p.name} (you)`:p.name,...recordRow(p),num(p.daysPlayed),day(p.lastAt),p.ref?labelled('View record',`View the record of ${p.name}`,()=>choosePlayer(p.ref)):'']),'No verified ranked completion fits these filters yet.'),
      el('p','muted',`${num(d.total)} named. ${num(d.unnamed.matches)} other finished matches count in the overview without a name.`),pager('players',d));
  }
  function choosePlayer(ref){state.player=ref;state.cursor={};clear();openTab('overview');}
  function drawMatches(box,d){
    const mine=d.scope==='me';
    put(box,mine?null:el('p','muted',d.player?`Verified ranked matches of ${d.player.name}.`:'Verified ranked matches of players on the leaderboards. Only their own player can open a match or its Jev log.'),
      table([...(mine?[]:['Player']),'Finished','Level','Opponent','Result','Solve time','Opponent’s time','Length','Clues',...(mine?['Eligibility']:[]),'Open'],d.matches.map(m=>[...(mine?[]:[m.yours?`${m.name} (you)`:m.name]),when(m.finishedAt),LEVEL[m.difficulty]??m.difficulty,RIVAL[m.opponent]??m.opponent,(mine?RESULT:THEIRS)[m.outcome]??m.outcome,time(m.solveMs),time(m.opponentSolveMs),time(m.lengthMs),num(m.clues),...(mine?[m.ranked?'Ranked':`Practice: ${words(m.reason)}`]:[]),
        m.id?el('span','row-actions',labelled('Report',`Open the report of the match finished ${when(m.finishedAt)}`,()=>openMatch(m.id)),labelled('Jev log',`Open the Jev log of the match finished ${when(m.finishedAt)}`,()=>showLog(m.id))):el('span','muted','Private')]),'No finished matches fit these filters yet.'),
      el('p','muted',`${num(d.total)} matches.`),pager('matches',d));
  }
  function showLog(match=null){state.match=match;state.cursor.log=null;state.log={source:'all',issue:'all'};$('log-source').value='all';$('log-issue').value='all';closeTurn();openTab('log');}
  function closeTurn(){state.turn=null;$('log-detail').hidden=true;$('log-detail').replaceChildren();}
  const held=t=>t.fits===null?t.actual?.kind==='backtrack'?'Undid a guess':'Not known':t.fits?'Fits the finished grid':t.actual?.kind==='assume'?'Wrong guess':'Built on a wrong guess';
  function drawLog(box,d){
    put(box,el('p','muted',d.match?'One match, every opponent step in order. ':`Opponent steps of your latest finished matches that fit the filters, up to ${num(d.matchLimit)}. Open an older one from Matches. `,d.match?button('Show recent matches','jv-link-btn',()=>showLog(null)):null),
      table([...(d.match?[]:['Match']),'Step','Time','Decided by','Jev chose','Played','Technique','Confidence','Choices','Decision time','Calls','How it held up',''],d.turns.map(t=>[...(d.match?[]:[when(t.finishedAt)]),num(t.turn),time(t.atMs),WHO[t.source],t.isJev?stepText(t.proposal):'Not asked',el('span',null,stepText(t.actual),t.overridden?el('b','row-tag','overruled'):null),words(t.technique),pct(t.confidence),num(t.candidates),ms(t.latencyMs),`${num(t.attempts)}${t.errorCode?` · ${words(t.errorCode)}`:''}`,t.fits===false?el('b','row-tag is-bad',held(t)):held(t),labelled('Inspect',`Inspect opponent step ${t.turn}`,()=>openTurn(t.match,t.seq))]),state.log.issue!=='all'||state.log.source!=='all'?'No opponent step fits these filters.':'No finished match with an opponent step yet. Offline practice is not recorded on the server.'),
      el('p','muted',`${num(d.total)} steps.`),pager('log',d));
  }
  async function openTurn(match,seq){
    const box=$('log-detail'),key=`${match}/${seq}`;state.turn=key;box.hidden=false;put(box,el('p','muted','Loading the decision…'));
    try{const t=await api(`/api/reports/log/${key}`);if(state.turn!==key)return;drawTurn(box,t,key);$('turn-title').focus();box.scrollIntoView({block:'start'});}catch(e){if(state.turn===key)put(box,el('p','empty-state jv-empty',problem(e)));}
  }
  const facts=rows=>el('dl','metric-list',...rows.map(([k,v])=>el('div','metric-row',el('dt',null,k),el('dd',null,v??'—'))));
  /** A read-only grid drawn from the recorded rows: starting clues in grey, the opponent's digits, and marks with a word as well as an outline. */
  function position(rows,givens,marks,label){
    const board=el('div','sudoku-board readonly log-board');board.setAttribute('role','grid');board.setAttribute('aria-label',label);
    rows.forEach((line,r)=>{const row=el('div','board-row');row.setAttribute('role','row');[...line].forEach((v,c)=>{const i=r*9+c,filled=v!=='.',given=givens[r][c]!=='.',here=marks.filter(([s])=>s?.cell===i),cell=el('div',['cell',given&&'given',c===2||c===5?'box-right':'',r===2||r===5?'box-bottom':'',c===8&&'end-column',r===8&&'end-row',...here.map(([,cls])=>cls)].filter(Boolean).join(' '),filled?v:'');
      cell.dataset.cell=String(i);cell.setAttribute('role','gridcell');cell.setAttribute('aria-label',`Row ${r+1}, column ${c+1}, ${filled?`${given?'clue ':''}${v}`:'empty'}${here.map(([,,text])=>`. ${text}`).join('')}`);if(here.length)cell.title=here.map(([,,text])=>text).join('. ');row.append(cell);});board.append(row);});
    return board;
  }
  function drawTurn(box,t,key){
    const p=t.position,title=el('h3',null,`Step ${num(t.turn)} · ${time(t.atMs)} into the race`);title.id='turn-title';title.tabIndex=-1;
    const board=p?position(p.rows,p.givens,[[t.proposal,'is-proposed','Jev’s choice'],[t.actual,'is-played','Played']],'Opponent board before this step'):null,o=t.outcome;
    put(box,el('div','section-heading',title,button('Close','small',closeTurn)),el('p','decided',el('b',null,`${WHO[t.source]}. `),t.sourceText,t.override?` ${t.override.text}`:t.isJev&&t.agrees?' The game played Jev’s choice.':''),
      t.missing.length?el('div','report-note',el('strong',null,'Missing from this record'),el('ul',null,...t.missing.map(m=>el('li',null,m.why)))):null,
      el('div','report-columns',
        el('section',null,el('h4',null,'Board before the step'),board??el('p','muted','The position could not be rebuilt, so it is not shown.'),p?el('p','mark-legend',t.proposal?el('span','is-proposed','Jev’s choice'):null,el('span','is-played','Played')):null,p?el('p','muted',`${num(p.filled)} squares filled, ${num(p.empty)} empty${p.openGuesses.length?`, resting on ${num(p.openGuesses.length)} open ${p.openGuesses.length===1?'guess':'guesses'}`:''}. The position matches its recorded fingerprint.`):null,
          p?el('details',null,el('summary',null,'Digits still open in each square'),table(['Square','Open digits'],Object.entries(p.pencilMarks).map(([k,v])=>[k,v.join(' ')]),'No open square.')):null),
        el('section',null,el('h4',null,'Decision'),facts([['Jev chose',t.isJev?stepText(t.proposal):'Jev was not asked'],['Played',stepText(t.actual)],['Technique',words(t.technique)],['Confidence',t.isJev?`${pct(t.confidence,1)} · not accuracy`:'No Jev answer'],['Probability of the played step',t.isJev?pct(t.probability,1):'No Jev answer'],['Lead over the second choice',t.isJev?pct(t.margin,1):'No Jev answer'],['Digits the look-ahead filled',t.previewPlacements===null?'—':`${num(t.previewPlacements)}, best on offer ${num(t.bestPreviewPlacements)}`],
          ['How it held up',held(t)],['Later undone',o.laterUndone?`Yes, at step ${num(o.undoneAtMove)}`:'No'],['Match',t.match?.outcome?`${RESULT[t.match.outcome]} · opponent ${t.match.opponentSolved?'solved it':'did not solve it'}`:'—'],['Model',t.model.used??(t.isJev?'Not recorded':'None used')],['Engine / policy version',`${t.model.engineVersion??'—'} / ${t.model.policyVersion??'—'}`],['Opponent level',LEVEL[t.model.difficulty]??'—']]))),
      el('details',null,el('summary',null,`Steps offered, in the order they were sent (${num(t.candidates.length)} of ${num(t.rawCandidates)} available)`),table(['#','Step','Technique','Reason','Jev’s probability','Open digits','Squares affected','Look-ahead digits','Look-ahead contradiction',''],t.candidates.map(c=>[c.order,stepText(c.step),words(c.technique),[c.because.unit,c.because.cells.join(' ')].filter(Boolean).join(': '),pct(c.probability,1),num(c.openDigits),num(c.affectedSquares),num(c.previewPlacements),c.previewContradiction?'Yes':'No',[c.proposed?'Jev’s choice':'',c.played?'played':''].filter(Boolean).join(', ')]),'No offered steps were recorded.')),
      t.question?el('details',null,el('summary',null,'Question and criteria sent to Jev'),el('p','muted','Rebuilt from the recorded steps, which match their fingerprint. Jev also got the board, the open digits and the steps above.'),el('div','question',el('b',null,`${words(t.question.id)} · ${t.question.type}`),el('p',null,t.question.instructions),el('pre',null,JSON.stringify(t.question.criteria,null,1)))):null,
      el('details',null,el('summary',null,'Timing, calls and errors'),facts([['Decision time',ms(t.timing.decisionMs)],['Preparing the choices',ms(t.timing.preprocessingMs)],['Waited for its turn',ms(t.timing.pacingWaitMs)],['Shortest time between steps',ms(t.timing.pacingMs)],['Look-ahead steps',num(t.timing.previewSteps)],['Calls',num(t.attempts)]]),t.calls?table(['Call','HTTP status','Outcome','Time','Tokens in / out'],t.calls.map(a=>[a.attempt,a.status??'None',a.outcome==='ok'?'Usable answer':words(a.outcome),ms(a.latencyMs),`${num(a.inputTokens)} / ${num(a.outputTokens)}`]),'No call was made for this step.'):null),
      p&&t.after?el('details',null,el('summary',null,'Board after the step'),position(t.after.rows,p.givens,[[t.actual,'is-played','Played']],'Opponent board after this step'),t.after.contradiction?el('p','muted','This position contradicts itself, so a guess before it was wrong.'):null):null,
      el('p','muted',t.reasoning),flagForm(t,key,board));
  }
  /** Flag → expected step and reason → review the exact file → download. The file is not sent from here. */
  function flagForm(t,key,board){
    if(!t.flag.allowed)return el('section','flag-box',el('h4',null,'Report a bad decision'),el('p','muted',t.flag.why,t.flag.heldUntil?` Come back after ${when(t.flag.heldUntil)}.`:''));
    const move=el('select'),reason=el('textarea'),status=el('p','muted'),review=el('div'),form=el('form','flag-form'),offered=new Set(t.candidates.map(c=>c.step.id)),others=t.legalSteps.filter(s=>s.id!==t.proposal.id),option=(value,text)=>{const o=el('option',null,text);o.setAttribute('value',value);return o;};
    move.append(option('','Choose the step you expected'));
    const fill=(label,list)=>{if(!list.length)return;const g=el('optgroup',null,...list.map(s=>option(s.id,stepText(s))));g.setAttribute('label',label);move.append(g);};
    fill('Offered to Jev',others.filter(s=>offered.has(s.id)));fill('Available, but not offered',others.filter(s=>!offered.has(s.id)));
    reason.setAttribute('maxlength',REASON_MAX);reason.setAttribute('rows','3');move.id='flag-move';reason.id='flag-reason';status.setAttribute('role','status');status.id='flag-status';review.id='flag-review';
    const stale=()=>review.replaceChildren();move.addEventListener('change',stale);reason.addEventListener('input',stale);
    board?.addEventListener('click',e=>{const i=Number(e.target.closest('[data-cell]')?.dataset.cell),here=others.filter(s=>s.cell===i);if(!here.length)return;move.value=here[0].id;stale();status.textContent=here.length===1?`Expected: ${stepText(here[0])}.`:`Expected: ${stepText(here[0])}. The list has ${here.length} steps for this square.`;});
    const submit=el('button','primary','Review the evidence file');submit.setAttribute('type','submit');
    form.addEventListener('submit',async e=>{e.preventDefault();if(!move.value){status.textContent='Choose the step you expected first.';return;}submit.disabled=true;status.textContent='Preparing…';stale();
      try{const file=await api(`/api/reports/log/${key}/evidence`,{method:'POST',body:{expectedMove:move.value,reason:reason.value}}),text=JSON.stringify(file,null,2),pre=el('pre','evidence-file',text),removed=file.report.removedFromReason;pre.tabIndex=0;pre.setAttribute('aria-label','Evidence file, exactly as it will be downloaded');
        status.textContent=removed?`Ready. ${removed} private-looking item${removed===1?' was':'s were'} removed from your reason. Check it below.`:'Ready. Check the file below, then download it.';
        review.replaceChildren(el('p',null,el('b','row-tag','Jagged'),` ${file.report.aboutText}. Expected: ${stepText(others.find(s=>s.id===file.report.expectedMove.id))}.`),pre,button('Download JSON','primary',()=>download(`jagged-typedoku-step-${t.turn}.json`,text)));}
      catch(err){status.textContent=problem(err);}finally{submit.disabled=false;}});
    const field=(label,control)=>{const l=el('label',null,label);l.setAttribute('for',control.id);return el('div','field',l,control);};
    form.append(field('The better step',move),field(`Why it is better (up to ${REASON_MAX} characters)`,reason),el('div','export-actions',submit),status,review);
    return el('section','flag-box',el('h4',null,'Report a bad decision as Jagged'),el('p','muted','This makes a file for TypeSafe with the position, the offered steps and Jev’s answer. It holds no name, account, match or server id. The file is not sent anywhere: you download it and decide who gets it.',t.flag.why?` ${t.flag.why}`:''),form);
  }
  // ----- filters
  const scopes=[...$('report-scope').querySelectorAll('[data-scope]')];
  function sync(){for(const b of scopes){const on=b.dataset.scope===state.filters.scope;b.setAttribute('aria-pressed',String(on));b.classList.toggle('selected',on);}$('scope-note').textContent={me:identity(),world:'Every finished match on this server, counted without names.',server:'Matches started from your verified Discord server.',channel:'Matches started from your verified Discord channel.'}[state.filters.scope];}
  for(const b of scopes)b.addEventListener('click',()=>{state.filters.scope=b.dataset.scope;state.player=null;state.cursor={};clear();sync();if(state.tab==='log')openTab('overview');else load();});
  for(const key of['period','difficulty','opponent','mode','outcome'])$(`filter-${key}`).addEventListener('change',e=>{state.filters[key]=e.target.value;state.cursor={};clear();load();});
  $('match-sort').addEventListener('change',e=>{state.sort=e.target.value;state.cursor.matches=null;load();});
  for(const key of['source','issue'])$(`log-${key}`).addEventListener('change',e=>{state.log[key]=e.target.value;state.cursor.log=null;load();});
  $('refresh-reports').addEventListener('click',()=>load());
  return {tabs:Object.keys(LOADERS),sync,clear,show(tab){state.tab=tab;sync();return load(tab);},showLog};
}
