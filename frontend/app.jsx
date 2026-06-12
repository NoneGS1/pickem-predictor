const { useState, useEffect, useRef, useMemo, useCallback } = React;
const API = "http://localhost:3001";

/* ================= MODEL ================= */
const W = { form:.40, h2h:.20, rating:.25, streak:.15 };
const sigmoid = x => 1/(1+Math.exp(-x));
const ratio = (a,b) => (a+b)>0 ? a/(a+b) : .5;

function winProb(A, B, isOpening){
  const form   = ratio(A.winrate, B.winrate);
  const h2h    = isOpening ? ((A.h2hW+A.h2hL)>0 ? A.h2hW/(A.h2hW+A.h2hL) : .5) : .5;
  const rating = ratio(A.rating, B.rating);
  const streak = sigmoid((A.streak-B.streak)/5);
  let p = W.form*form + W.h2h*h2h + W.rating*rating + W.streak*streak;
  p = Math.min(.999, Math.max(.001, p));
  const n = isOpening ? A.h2hW+A.h2hL : 0;
  let ci = null;
  if (n >= 5){
    const m = 1.96*Math.sqrt(p*(1-p)/n);
    ci = [Math.max(0,p-m), Math.min(1,p+m)];
  }
  return { p, n, ci, lowN: n < 5 };
}

/* ================= SWISS ENGINE ================= */
const pairKey = (a,b) => Math.min(a,b)+"-"+Math.max(a,b);

// Greedy highest-vs-lowest pairing for 4- and 8-team groups.
// `sorted` is best-seed-first. Each team tries the lowest-seeded remaining
// partner first (the "clean" pattern is 1v8,2v7,3v6,4v5 / 1v4,2v3), skipping
// stage rematches. Backtracks so a bad early pick can never force a dead-end
// rematch later; only falls back to a rematch if every pairing requires one.
function pairGreedy(sorted, played){
  function search(remaining){
    if (remaining.length === 0) return [];
    const a = remaining[0];
    const rest = remaining.slice(1);
    for (let pass = 0; pass < 2; pass++){
      for (let i = rest.length-1; i >= 0; i--){
        const b = rest[i];
        if (pass === 0 && played.has(pairKey(a,b))) continue;
        const remaining2 = rest.slice(0,i).concat(rest.slice(i+1));
        const sub = search(remaining2);
        if (sub !== null) return [[a,b], ...sub];
      }
    }
    return null;
  }
  return search(sorted);
}

// Valve's official 6-team pairing priority table (seed positions, 0-indexed).
// Walk top-to-bottom; use the first row that produces no stage rematch.
const SIX_GROUP_PRIORITY = [
  [[0,5],[1,4],[2,3]],
  [[0,5],[1,3],[2,4]],
  [[0,4],[1,5],[2,3]],
  [[0,4],[1,3],[2,5]],
  [[0,3],[1,5],[2,4]],
  [[0,3],[1,4],[2,5]],
  [[0,5],[1,2],[3,4]],
  [[0,4],[1,2],[3,5]],
  [[0,2],[1,5],[3,4]],
  [[0,2],[1,4],[3,5]],
  [[0,3],[1,2],[4,5]],
  [[0,2],[1,3],[4,5]],
  [[0,1],[2,5],[3,4]],
  [[0,1],[2,4],[3,5]],
  [[0,1],[2,3],[4,5]],
];

function pairSixGroup(sorted, played){
  for (const row of SIX_GROUP_PRIORITY){
    const ps = row.map(([i,j]) => [sorted[i], sorted[j]]);
    if (ps.every(([a,b]) => !played.has(pairKey(a,b)))) return ps;
  }
  return SIX_GROUP_PRIORITY[SIX_GROUP_PRIORITY.length-1].map(([i,j]) => [sorted[i], sorted[j]]);
}

// teams: [{id, seed, name, winrate, h2hW, h2hL, rating, streak, newRoster}]
// pairs: opening pairs of ids. decide(match) -> winnerId.
function runBracket(teams, pairs, decide){
  const rec = {}; teams.forEach(t => rec[t.id] = {w:0,l:0});
  const byId = {}; teams.forEach(t => byId[t.id] = t);
  const matches = [], byes = [], finals = {};
  const played = new Set();
  const opponents = {}; teams.forEach(t => opponents[t.id] = []);
  const makeKey = (g,a,b) => g+"|"+Math.min(a,b)+"-"+Math.max(a,b);
  // Buchholz / Difficulty Score (recomputed live every round, per Valve's
  // rules): sum of (wins - losses) of every opponent a team has faced so
  // far, using each opponent's CURRENT record — not its record at the time
  // they played.
  const buchholz = id => opponents[id].reduce((s,o) => s + (rec[o].w - rec[o].l), 0);

  function settle(id){
    const r = rec[id];
    if (r.w === 3 || r.l === 3) finals[id] = r.w+":"+r.l;
  }
  function playGroup(group, ps, round){
    for (const [a,b] of ps){
      const pr = winProb(byId[a], byId[b], round === 1);
      const m = { key:makeKey(group,a,b), group, round, a, b,
                  p:pr.p, ci:pr.ci, n:pr.n, lowN:pr.lowN, winner:null };
      m.winner = decide(m);
      const loser = m.winner === a ? b : a;
      rec[m.winner].w++; rec[loser].l++;
      settle(m.winner); settle(loser);
      played.add(pairKey(a,b));
      opponents[a].push(b); opponents[b].push(a);
      matches.push(m);
    }
  }

  playGroup("0:0", pairs, 1);

  for (let round = 2; round <= 5; round++){
    const groups = {};
    teams.forEach(t => {
      const r = rec[t.id];
      if (r.w < 3 && r.l < 3) (groups[r.w+":"+r.l] = groups[r.w+":"+r.l] || []).push(t.id);
    });
    // Snapshot Buchholz for every still-active team BEFORE any round-N match
    // is played. All of round N is seeded from round N-1 standings at once -
    // a group's seeding must not be contaminated by another group's
    // already-played round-N results.
    const bh = {};
    Object.values(groups).forEach(ids => ids.forEach(id => { bh[id] = buchholz(id); }));
    const names = Object.keys(groups).sort((x,y)=>{
      const [xw,xl]=x.split(":").map(Number), [yw,yl]=y.split(":").map(Number);
      return (yw-yl)-(xw-xl) || yw-xw;
    });
    for (const g of names){
      // Seed order within the group: record (constant within the group) ->
      // Buchholz desc -> initial seed asc.
      const ids = groups[g].slice().sort((a,b) =>
        bh[b] - bh[a] || byId[a].seed - byId[b].seed);
      // 16-team groups never recur after round 1; only 4/6/8-team groups
      // appear from round 2 onward, and a 16-team / 5-round Swiss never
      // produces an odd-sized group, so there is no bye case.
      const ps = ids.length === 6 ? pairSixGroup(ids, played) : pairGreedy(ids, played);
      playGroup(g, ps, round);
    }
  }
  return { matches, byes, finals, rec };
}

const makeDecideModel = overrides => m =>
  overrides[m.key] !== undefined ? overrides[m.key] : (m.p >= .5 ? m.a : m.b);

function simulate(teams, pairs, overrides, runs){
  const stats = {};
  teams.forEach(t => stats[t.id] = {});
  const decide = m => overrides[m.key] !== undefined
    ? overrides[m.key] : (Math.random() < m.p ? m.a : m.b);
  for (let i=0;i<runs;i++){
    const { finals } = runBracket(teams, pairs, decide);
    for (const id in finals){
      const r = finals[id];
      stats[id][r] = (stats[id][r]||0)+1;
    }
  }
  return teams.map(t => {
    const s = stats[t.id];
    let adv=0, elim=0, best=null, bestCt=-1;
    for (const r in s){
      if (r.startsWith("3")) adv += s[r]; else elim += s[r];
      if (s[r] > bestCt){ bestCt = s[r]; best = r; }
    }
    return { id:t.id, name:t.name, adv:adv/runs, elim:elim/runs,
             best, bestPct:bestCt/runs, detail:s };
  }).sort((a,b)=>b.adv-a.adv);
}

/* ================= HELPERS ================= */
const pct = p => Math.round(p*100)+"%";
const fmtStreak = s => s > 0 ? "+"+s : String(s);
const nextGroup = (g, win) => {
  const [w,l] = g.split(":").map(Number);
  const nw = win? w+1 : w, nl = win? l : l+1;
  return nw===3 ? `${nw}:${nl} ✓` : nl===3 ? `${nw}:${nl} ✗` : `${nw}:${nl}`;
};

const emptyRosterSlot = () => ({
  name:"", status:"idle", // idle | loading | ok | fail
  stats:null,             // {winrate, rating, streak, mapsLan, resolvedName}
  manual:{winrate:"", rating:"", streak:""},
});
const emptyH2H = () => ({ status:"idle", aW:"", bW:"", days:"90" });

const STORAGE_KEY = "cs2pickem.roster.v1";
function loadStored(){
  try{
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const data = JSON.parse(raw);
    if (!Array.isArray(data.roster) || data.roster.length !== 16) return null;
    if (!Array.isArray(data.seedOrder) || data.seedOrder.length !== 16) return null;
    return data;
  }catch(_){ return null; }
}

/* ================= APP ================= */
function App(){
  const stored = loadStored();
  const [screen, setScreen] = useState(stored ? "rank" : "roster"); // roster | rank | main
  const [tab, setTab] = useState("bracket");            // bracket | stats | sim
  const [roster, setRoster] = useState(stored ? stored.roster : Array.from({length:16}, emptyRosterSlot));
  const [seedOrder, setSeedOrder] = useState(stored ? stored.seedOrder : Array.from({length:16},(_,i)=>i));
  const [h2h, setH2HState] = useState(stored && stored.h2h ? stored.h2h : {});
  const [pasteText, setPasteText] = useState("");
  const [pasteErr, setPasteErr] = useState("");
  const [err, setErr] = useState("");
  const [teams, setTeams] = useState(null);
  const [pairs, setPairs] = useState(null);
  const [overrides, setOverrides] = useState({});
  const [sim, setSim] = useState(null);
  const [simBusy, setSimBusy] = useState(false);
  const dragIdx = useRef(null);

  useEffect(()=>{
    try{ localStorage.setItem(STORAGE_KEY, JSON.stringify({roster, seedOrder, h2h})); }catch(_){}
  }, [roster, seedOrder, h2h]);

  /* ---------- roster handlers ---------- */
  const setRosterSlot = (idx, patch) => setRoster(rs => rs.map((s,i)=>
    i!==idx ? s : { ...s, ...patch }));

  async function fetchTeam(idx, nameOverride){
    const name = (nameOverride !== undefined ? nameOverride : roster[idx].name).trim();
    if (!name) return;
    setRosterSlot(idx, { status:"loading" });
    try{
      const res = await fetch(`${API}/api/team/${encodeURIComponent(name)}/stats`);
      if (!res.ok) throw new Error();
      const d = await res.json();
      setRosterSlot(idx, { status:"ok", stats:{
        winrate: d.winRateLan, rating: d.avgRating,
        streak: d.streak, mapsLan: d.mapsLan, resolvedName: d.team,
      }});
    }catch(_){
      setRosterSlot(idx, { status:"fail", stats:null });
    }
  }

  const rosterNames = roster.map(s=>s.name.trim());
  const rosterValid = rosterNames.every(Boolean) &&
    new Set(rosterNames.map(n=>n.toLowerCase())).size === 16;

  function applyPaste(){
    const lines = pasteText.split("\n").map(l=>l.trim()).filter(Boolean);
    if (lines.length !== 16){
      setPasteErr(`Expected exactly 16 team names, got ${lines.length}.`);
      return;
    }
    const lower = lines.map(l=>l.toLowerCase());
    if (new Set(lower).size !== 16){
      setPasteErr("Duplicate team names found — each of the 16 must be unique.");
      return;
    }
    setPasteErr("");
    setRoster(lines.map(name => ({...emptyRosterSlot(), name})));
    setSeedOrder(Array.from({length:16},(_,i)=>i));
    setH2HState({});
    lines.forEach((name,i)=> fetchTeam(i, name));
  }

  /* ---------- seed ranking handlers ---------- */
  function moveSeed(from, to){
    if (from===to) return;
    setSeedOrder(order => {
      const next = [...order];
      const [item] = next.splice(from,1);
      next.splice(to,0,item);
      return next;
    });
  }

  const setH2H = (key, patch) => setH2HState(h => ({...h, [key]: {...emptyH2H(), ...h[key], ...patch}}));

  async function doFetchH2H(key, loName, hiName, days){
    try{
      const d = +days;
      const qs = Number.isFinite(d) && d>0 ? `?days=${d}` : "";
      const res = await fetch(`${API}/api/h2h/${encodeURIComponent(loName)}/${encodeURIComponent(hiName)}${qs}`);
      if (!res.ok) throw new Error();
      const data = await res.json();
      setH2H(key, { status:"ok", aW:String(data.teamAWins), bW:String(data.teamBWins) });
    }catch(_){
      setH2H(key, { status:"fail" });
    }
  }
  function refetchH2H(key, loIdx, hiIdx){
    const loName = roster[loIdx].name.trim(), hiName = roster[hiIdx].name.trim();
    if (!loName || !hiName) return;
    setH2H(key, { status:"loading" });
    doFetchH2H(key, loName, hiName, (h2h[key]||emptyH2H()).days);
  }

  /* ---------- build teams ---------- */
  function slotValue(slot, key){
    // prefer fetched value; manual fills gaps or replaces on failure
    const man = slot.manual[key];
    if (man !== "" && man !== undefined && Number.isFinite(+man)) return +man;
    const v = slot.stats ? slot.stats[key] : null;
    return (v === null || v === undefined) ? null : +v;
  }

  // Round 1 is DERIVED from seedOrder: seed k+1 vs seed k+9 (1v9..8v16),
  // never inferred from roster position or any matchup-entry order.
  function generate(){
    const t = [];
    for (let seedIdx=0; seedIdx<16; seedIdx++){
      const rosterIdx = seedOrder[seedIdx];
      const s = roster[rosterIdx];
      const winrate = slotValue(s,"winrate"), rating = slotValue(s,"rating"), streak = slotValue(s,"streak");
      if ([winrate,rating,streak].some(v => v === null)){
        setErr(`Seed ${seedIdx+1} — ${s.name}: stats incomplete. Fetch failed values must be entered manually.`);
        return;
      }
      t.push({
        id: seedIdx, seed: seedIdx+1, name: s.name.trim(),
        winrate, rating, streak, h2hW:0, h2hL:0,
        newRoster: !!(s.stats && (
          (s.stats.mapsLan !== null && s.stats.mapsLan < 10) ||
          (s.stats.resolvedName &&
           s.stats.resolvedName.toLowerCase() !== s.name.trim().toLowerCase())
        )),
      });
    }
    const p = [];
    for (let k=0; k<8; k++){
      const idxK = seedOrder[k], idx8 = seedOrder[k+8];
      const key = pairKey(idxK, idx8);
      const rec = h2h[key];
      if (rec){
        const lo = Math.min(idxK, idx8);
        const selfW = (idxK===lo ? rec.aW : rec.bW) || 0;
        const oppW  = (idxK===lo ? rec.bW : rec.aW) || 0;
        t[k].h2hW = +selfW || 0; t[k].h2hL = +oppW || 0;
        t[k+8].h2hW = +oppW || 0; t[k+8].h2hL = +selfW || 0;
      }
      p.push([k, k+8]);
    }
    setErr("");
    setTeams(t); setPairs(p);
    setOverrides({}); setSim(null);
    setScreen("main"); setTab("bracket");
  }

  /* ---------- bracket (deterministic) ---------- */
  const bracket = useMemo(()=>{
    if (!teams) return null;
    return runBracket(teams, pairs, makeDecideModel(overrides));
  }, [teams, pairs, overrides]);

  // prune overrides whose pairing no longer exists
  useEffect(()=>{
    if (!bracket) return;
    const live = new Set(bracket.matches.map(m=>m.key));
    const stale = Object.keys(overrides).filter(k=>!live.has(k));
    if (stale.length){
      const next = {...overrides};
      stale.forEach(k=>delete next[k]);
      setOverrides(next);
    }
  }, [bracket]);

  const toggleOverride = (key, pick) => setOverrides(o => {
    const next = {...o};
    if (next[key] === pick) delete next[key]; else next[key] = pick;
    return next;
  });

  function runSim(){
    setSimBusy(true);
    setTimeout(()=>{
      setSim({ rows: simulate(teams, pairs, overrides, 10000), runs:10000 });
      setSimBusy(false);
      setTab("sim");
    }, 30);
  }

  /* ================= RENDER ================= */
  if (screen === "roster") return (
    <div className="wrap">
      <Header/>
      <div className="toolbar">
        <span className="sub">Step 1 of 2 — Build the 16-team roster for this event. Type a team name and click away —
        stats are fetched from the backend automatically. If a fetch fails, fill that team's stats manually in the dashed box.</span>
      </div>
      {err && <div className="errbox">{err}</div>}
      <div className="paste-box">
        <label className="mini-label">Or paste all 16 team names (one per line)</label>
        <textarea rows={6} value={pasteText} onChange={e=>setPasteText(e.target.value)}
                  placeholder={"Vitality\nNAVI\nFalcons\n..."}/>
        {pasteErr && <div className="errbox">{pasteErr}</div>}
        <div className="toolbar">
          <button className="btn-ghost" onClick={applyPaste}>Apply pasted list</button>
          <span className="sub">Each line is matched against the team-stats backend; unmatched names show a ✗ below for manual fixing.</span>
        </div>
      </div>
      <div className="roster-grid">
        {roster.map((slot,idx)=>(
          <RosterSlot key={idx} slot={slot}
            onName={v=>setRosterSlot(idx,{name:v, status:"idle", stats:null})}
            onBlur={()=>fetchTeam(idx)}
            onManual={(k,v)=>setRosterSlot(idx,{manual:{...slot.manual,[k]:v}})}/>
        ))}
      </div>
      <div className="toolbar">
        <span className="sub">
          {rosterNames.filter(Boolean).length}/16 named
          {rosterNames.every(Boolean) && !rosterValid ? " — duplicate names found, each of the 16 must be unique" : ""}
        </span>
        <div className="spacer"/>
        <button className="btn" disabled={!rosterValid} onClick={()=>setScreen("rank")}>Next: Rank Seeds →</button>
      </div>
    </div>
  );

  if (screen === "rank") return (
    <div className="wrap">
      <Header/>
      <div className="toolbar">
        <span className="sub">Step 2 of 2 — Drag teams into seed order (seed 1 = top). Seeds 1-8 are Direct Invites,
        9-16 are Stage Qualifiers — the round 1 preview below (1v9 .. 8v16) updates live as you reorder.</span>
      </div>
      {err && <div className="errbox">{err}</div>}
      <div className="seed-list">
        {seedOrder.map((rosterIdx, i) => (
          <React.Fragment key={rosterIdx}>
            {i===0 && <div className="seed-tier-label">Direct Invites — Seeds 1-8</div>}
            {i===8 && <div className="seed-divider">Stage Qualifiers — Seeds 9-16</div>}
            <SeedItem idx={i} team={roster[rosterIdx]}
              onDragStart={()=>{dragIdx.current=i;}}
              onDragOver={e=>e.preventDefault()}
              onDrop={e=>{e.preventDefault(); if(dragIdx.current!==null){moveSeed(dragIdx.current,i); dragIdx.current=null;}}}
              onDragEnd={()=>{dragIdx.current=null;}}/>
          </React.Fragment>
        ))}
      </div>
      <div className="r1-preview">
        <h3>Round 1 Preview</h3>
        {Array.from({length:8},(_,k)=>{
          const idxK = seedOrder[k], idx8 = seedOrder[k+8];
          const key = pairKey(idxK, idx8);
          const lo = Math.min(idxK, idx8), hi = Math.max(idxK, idx8);
          const rec = h2h[key] || emptyH2H();
          return (
            <R1PreviewRow key={key} k={k}
              teamK={roster[idxK]} team8={roster[idx8]} rec={rec}
              onH2H={patch=>setH2H(key, patch)}
              onApplyH2H={()=>refetchH2H(key, lo, hi)}
              loIsK={idxK===lo}/>
          );
        })}
      </div>
      <div className="toolbar">
        <button className="btn-ghost" onClick={()=>setScreen("roster")}>← Back to Roster</button>
        <div className="spacer"/>
        <button className="btn" onClick={generate}>Generate Predictions →</button>
      </div>
    </div>
  );

  return (
    <div className="wrap">
      <Header>
        <div className="spacer"/>
        <button className="btn" onClick={runSim} disabled={simBusy}>{simBusy?"Simulating…":"Simulate 10,000 Runs"}</button>
        <button className="btn-ghost" onClick={()=>setOverrides({})}>Reset Overrides</button>
        <button className="btn-ghost" onClick={()=>setScreen("rank")}>← Edit Seeds</button>
      </Header>
      <div className="tabs">
        <button className={"tab"+(tab==="bracket"?" active":"")} onClick={()=>setTab("bracket")}>Bracket View</button>
        <button className={"tab"+(tab==="stats"?" active":"")} onClick={()=>setTab("stats")}>Statistical View</button>
        <button className={"tab"+(tab==="sim"?" active":"")} onClick={()=>setTab("sim")} disabled={!sim}>Simulation Results</button>
      </div>
      {tab!=="sim" && <p className="sub" style={{marginBottom:12}}>
        Click a team to override the winner (click again to undo). Overrides are marked ✎ and downstream pairings recalculate automatically.
        {Object.keys(overrides).length>0 && <b style={{color:"var(--accent)"}}> {Object.keys(overrides).length} override(s) active.</b>}
      </p>}
      {tab==="bracket" && <Bracket data={bracket} teams={teams} detail={false} overrides={overrides} onPick={toggleOverride}/>}
      {tab==="stats"   && <Bracket data={bracket} teams={teams} detail={true}  overrides={overrides} onPick={toggleOverride}/>}
      {tab==="sim"     && sim && <SimPanel sim={sim}/>}
    </div>
  );
}

const Header = ({children}) => (
  <header>
    <h1>CS2 Major <span className="hl">Pick'em</span></h1>
    <span className="badge">SWISS SYSTEM</span>
    {children}
  </header>
);

/* ================= ROSTER / SEED RANKING ================= */
function RosterSlot({slot, onName, onBlur, onManual}){
  const s = slot.stats;
  const missing = k => !s || s[k] === null || s[k] === undefined;
  const needManual = slot.status==="fail" ||
    (slot.status==="ok" && ["winrate","rating","streak"].some(missing));
  return (
    <div className="tslot">
      <div className="tname-row">
        <input value={slot.name} placeholder="Team name (e.g. NAVI)"
               onChange={e=>onName(e.target.value)} onBlur={onBlur}/>
        {slot.status==="loading" && <span className="spinner"/>}
        {slot.status==="ok" && <span className="stat-ok">✓</span>}
        {slot.status==="fail" && <span className="stat-fail">✗</span>}
      </div>
      {slot.status==="ok" && s && (
        <div className="fetched">
          <span>Resolved: <b>{s.resolvedName}</b></span>
          <span>Win rate (LAN): <b>{s.winrate ?? "—"}%</b></span>
          <span>Avg rating: <b>{s.rating ?? "—"}</b></span>
          <span>Streak: <b>{s.streak !== null ? fmtStreak(s.streak) : "—"}</b></span>
          <span>Maps (LAN, 12mo): <b>{s.mapsLan ?? "—"}</b></span>
        </div>
      )}
      {needManual && (
        <div className="manual">
          <div className="full" style={{fontSize:11,color:"var(--warn)"}}>
            {slot.status==="fail" ? "Stats fetch failed — enter manually:" : "Some stats missing — fill the gaps:"}
          </div>
          {[["winrate","Win rate (LAN, %)"],["rating","Avg HLTV Rating 2.0"],
            ["streak","Streak (+/−)"]].map(([k,label])=>(
            <div key={k}>
              <label>{label}</label>
              <input value={slot.manual[k]} onChange={e=>onManual(k,e.target.value)}
                     placeholder={slot.status==="ok" && !missing(k) ? String(s[k]) : ""}/>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function SeedItem({idx, team, onDragStart, onDragOver, onDrop, onDragEnd}){
  return (
    <div className="seed-item" draggable
         onDragStart={onDragStart} onDragOver={onDragOver} onDrop={onDrop} onDragEnd={onDragEnd}>
      <span className="drag-handle">⠿</span>
      <span className="seed-num">#{idx+1}</span>
      <span className="seed-name">{team.name || "—"}</span>
    </div>
  );
}

function R1PreviewRow({k, teamK, team8, rec, onH2H, onApplyH2H, loIsK}){
  const kWinsKey = loIsK ? "aW" : "bW";
  const w8Key = loIsK ? "bW" : "aW";
  return (
    <div className="r1-row">
      <span className="seed-tag">#{k+1}</span>
      <span className="r1-team">{teamK.name || "—"}</span>
      <span className="r1-vs">vs</span>
      <span className="r1-team">{team8.name || "—"}</span>
      <span className="seed-tag">#{k+9}</span>
      <span className="h2h-inline">
        {rec.status==="loading" && <span className="spinner"/>}
        {rec.status==="fail" && <span className="warn-tag">fetch failed</span>}
        <input style={{width:46}} value={rec[kWinsKey]||""} onChange={e=>onH2H({[kWinsKey]:e.target.value})} placeholder="0"/>
        <span className="sub">–</span>
        <input style={{width:46}} value={rec[w8Key]||""} onChange={e=>onH2H({[w8Key]:e.target.value})} placeholder="0"/>
        <span className="sub">H2H, last</span>
        <input style={{width:46}} value={rec.days} onChange={e=>onH2H({days:e.target.value})}
               onKeyDown={e=>{ if(e.key==="Enter") onApplyH2H(); }} placeholder="90"/>
        <span className="sub">d</span>
        <button className="btn-ghost btn-small" onClick={onApplyH2H}
                disabled={!teamK.name.trim() || !team8.name.trim()}>Apply</button>
      </span>
    </div>
  );
}

/* ================= BRACKET ================= */
function Bracket({data, teams, detail, overrides, onPick}){
  if (!data) return null;
  const { matches, byes, finals } = data;
  const byGroup = {};
  matches.forEach(m => (byGroup[m.group] = byGroup[m.group] || []).push(m));
  const byesByGroup = {};
  byes.forEach(b => (byesByGroup[b.group] = byesByGroup[b.group] || []).push(b));

  const finList = rec => teams.filter(t=>finals[t.id]===rec).map(t=>({name:t.name, rec}));
  const adv30=finList("3:0"), elim03=finList("0:3"), adv31=finList("3:1"),
        elim13=finList("1:3"), adv32=finList("3:2"), elim23=finList("2:3");

  const Group = ({g, cls}) => (
    <div className="group">
      <div className={"group-tag "+(cls||"")}>{g}</div>
      {(byGroup[g]||[]).map(m =>
        <MatchNode key={m.key} m={m} teams={teams} detail={detail}
                   overridden={overrides[m.key]!==undefined} onPick={onPick} overrides={overrides}/>)}
      {(byesByGroup[g]||[]).map((b,i)=>
        <div key={i} className="bye">{teams[b.team].name} — bye (odd group)</div>)}
      {!(byGroup[g]||[]).length && !(byesByGroup[g]||[]).length &&
        <div className="bye">no matches</div>}
    </div>
  );
  const Zone = ({title,list,cls}) => (
    <div className={"zone "+cls}>
      <h4>{title}</h4>
      {list.length ? list.map((x,i)=>
        <div key={i} className="zt"><span>{x.name}</span><span className="rec">{x.rec}</span></div>)
        : <div className="empty">decided downstream…</div>}
    </div>
  );
  const Arrow = () => <div className="arrow-col">›</div>;

  return (
    <div className="bracket-scroll">
      <div className={"bracket"+(detail?" detail":"")}>
        <div className="col"><div className="col-head">Round 1 · 0:0</div><Group g="0:0"/></div><Arrow/>
        <div className="col"><div className="col-head">Round 2</div><Group g="1:0"/><Group g="0:1"/></div><Arrow/>
        <div className="col"><div className="col-head">Round 3</div><Group g="2:0"/><Group g="1:1"/><Group g="0:2"/></div><Arrow/>
        <div className="col"><div className="col-head">Round 4</div>
          <Zone title="3:0 — Advanced" list={adv30} cls="adv"/>
          <Group g="2:1"/><Group g="1:2"/>
          <Zone title="0:3 — Eliminated" list={elim03} cls="elim"/>
        </div><Arrow/>
        <div className="col"><div className="col-head">Round 5</div>
          <Zone title="3:1 — Advanced" list={adv31} cls="adv"/>
          <Group g="2:2"/>
          <Zone title="1:3 — Eliminated" list={elim13} cls="elim"/>
        </div><Arrow/>
        <div className="col"><div className="col-head">Final</div>
          <Zone title={`Qualified (${adv30.length+adv31.length+adv32.length})`} list={[...adv30,...adv31,...adv32]} cls="adv"/>
          <Zone title={`Eliminated (${elim03.length+elim13.length+elim23.length})`} list={[...elim03,...elim13,...elim23]} cls="elim"/>
        </div>
      </div>
    </div>
  );
}

function MatchNode({m, teams, detail, overridden, onPick, overrides}){
  const A = teams[m.a], B = teams[m.b];
  const winnerId = overrides[m.key] !== undefined ? overrides[m.key] : (m.p >= .5 ? m.a : m.b);
  const pa = Math.round(m.p*100), pb = 100-pa;

  if (!detail) return (
    <div className={"match"+(overridden?" overridden":"")}
         onClick={()=>onPick(m.key, winnerId===m.a ? m.b : m.a)}
         title="Click to flip the predicted winner">
      {overridden && <span className="ov-mark">✎</span>}
      <div className="m-simple">
        <span className={"side"+(winnerId===m.a?" w":"")}>
          <span className="tn">{A.name}</span><span className="pb">{pa}%</span>
        </span>
        <span className="mvs">vs</span>
        <span className={"side right"+(winnerId===m.b?" w":"")}>
          <span className="pb">{pb}%</span><span className="tn">{B.name}</span>
        </span>
      </div>
    </div>
  );

  const Row = ({label, va, vb, hi}) => (
    <tr><th>{label}</th>
      <td className={hi==="a"?"b":""}>{va}</td>
      <td className={hi==="b"?"b":""}>{vb}</td></tr>
  );
  const ciTxt = m.lowN ? `n=${m.n} — CI unavailable` : `95% CI: ${pct(m.ci[0])}–${pct(m.ci[1])} (n=${m.n})`;
  const isOpening = m.round === 1;

  return (
    <div className={"match m-detail"+(overridden?" overridden":"")}>
      {overridden && <span className="ov-mark">✎</span>}
      <div className={"mteam"+(winnerId===m.a?" w":"")} onClick={()=>onPick(m.key, m.a)}>
        <span className="tn">{A.name}</span><span className="tp">{pa}%</span>
      </div>
      <div className="pbar"><span className="fa" style={{width:pa+"%"}}/><span className="fb" style={{width:pb+"%"}}/></div>
      <div className={"mteam"+(winnerId===m.b?" w":"")} onClick={()=>onPick(m.key, m.b)}>
        <span className="tn">{B.name}</span><span className="tp">{pb}%</span>
      </div>
      <div className="ci">{ciTxt}</div>
      <table className="stat-table"><tbody>
        <Row label="Win rate (LAN)" va={A.winrate+"%"} vb={B.winrate+"%"} hi={A.winrate>B.winrate?"a":"b"}/>
        <Row label="H2H" va={isOpening?`${A.h2hW}W – ${A.h2hL}L`:"n/a"} vb={isOpening?`${B.h2hW}W – ${B.h2hL}L`:"n/a"}
             hi={isOpening?(A.h2hW>B.h2hW?"a":"b"):null}/>
        <Row label="Avg rating" va={A.rating.toFixed(2)} vb={B.rating.toFixed(2)} hi={A.rating>B.rating?"a":"b"}/>
        <Row label="Streak" va={fmtStreak(A.streak)} vb={fmtStreak(B.streak)} hi={A.streak>B.streak?"a":"b"}/>
      </tbody></table>
      <div className="flags">
        {m.lowN && isOpening && <span className="flag">⚠ Low sample size (H2H &lt; 5)</span>}
        {!isOpening && <span className="flag" style={{color:"var(--muted)",borderColor:"var(--line)"}}>H2H neutral after round 1</span>}
        {A.newRoster && <span className="flag">⚠ {A.name}: new roster</span>}
        {B.newRoster && <span className="flag">⚠ {B.name}: new roster</span>}
      </div>
    </div>
  );
}

/* ================= SIM PANEL ================= */
function SimPanel({sim}){
  const f = x => ((x||0)/sim.runs*100).toFixed(1)+"%";
  return (
    <div className="panel">
      <h2>Monte Carlo Results</h2>
      <p className="ps">{sim.runs.toLocaleString()} simulations · outcomes sampled from model win probabilities · overrides enforced where the same pairing occurs</p>
      <div style={{overflowX:"auto"}}>
        <table className="sim"><thead><tr>
          <th>#</th><th>Team</th><th>Advance %</th><th>Eliminated %</th><th>Most Likely Record</th>
          <th>3:0</th><th>3:1</th><th>3:2</th><th>2:3</th><th>1:3</th><th>0:3</th>
        </tr></thead><tbody>
          {sim.rows.map((r,i)=>(
            <tr key={r.id}>
              <td className="num">{i+1}</td>
              <td><b>{r.name}</b></td>
              <td className="num"><span className="minibar"><i style={{width:r.adv*100+"%",background:"var(--green)"}}/></span><span className="adv-c">{(r.adv*100).toFixed(1)}%</span></td>
              <td className="num"><span className="minibar"><i style={{width:r.elim*100+"%",background:"var(--red)"}}/></span><span className="elim-c">{(r.elim*100).toFixed(1)}%</span></td>
              <td className="num">{r.best} in {(r.bestPct*100).toFixed(0)}% of runs</td>
              <td className="num">{f(r.detail["3:0"])}</td>
              <td className="num">{f(r.detail["3:1"])}</td>
              <td className="num">{f(r.detail["3:2"])}</td>
              <td className="num">{f(r.detail["2:3"])}</td>
              <td className="num">{f(r.detail["1:3"])}</td>
              <td className="num">{f(r.detail["0:3"])}</td>
            </tr>
          ))}
        </tbody></table>
      </div>
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root")).render(<App/>);
