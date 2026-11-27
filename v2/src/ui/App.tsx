import { useEffect, useMemo, useRef, useState } from "react";
import eventData from "../data/event.json";
import {
  emptyResults, favouriteDecider, runTournament, winProb, RECORDS,
  type EventConfig, type Results, type TournamentOutcome,
} from "../engine/tournament";
import { pairKey, type Result, type StageMatch, type TeamId } from "../engine/swiss";
import type { Category, SwissPicks } from "../engine/pickem";
import { computeBatched, type SimMessage, type SimRequest, type SimResponse } from "./worker-api";
import shippedResults from "../data/results.json";
import SimWorker from "./sim.worker.ts?worker&inline";

type EventFile = EventConfig & {
  teams: (EventConfig["teams"][0] & { vrsPoints: number; roster: string[]; playerElo: number; teamElo: number; note?: string })[];
  meta: { vrsSnapshot: string; trainedThrough: string; model: string; standInPenalty: number; sources: string[];
    backtest: Record<string, { testTop: { ll: number; acc: number; n: number } }> };
};
const EV = eventData as unknown as EventFile;
const STAGE_KEYS = ["stage1", "stage2", "stage3", "playoffs"] as const;
type StageKey = typeof STAGE_KEYS[number];

/* ---------------- persisted state ---------------- */
type Saved = {
  real: Results; whatIf: Results; adj: Record<number, number>;
  locked: Partial<SwissPicks>[]; runs: number; sigma: number;
};
export const STORE = "pickem-v2:singapore-2026";
/** Real results bundled with the app (e.g. finished stages); merged under anything the viewer entered. */
const SHIPPED = shippedResults as Results;
const withShipped = (real: Results): Results => {
  const out = emptyResults();
  for (const k of STAGE_KEYS) {
    const keys = new Set(SHIPPED[k].map(r => pairKey(r.a, r.b)));
    out[k] = [...SHIPPED[k], ...real[k].filter(r => !keys.has(pairKey(r.a, r.b)))];
  }
  return out;
};
const fresh = (): Saved => ({ real: withShipped(emptyResults()), whatIf: emptyResults(), adj: {}, locked: [{}, {}, {}], runs: 20000, sigma: 30 });
function load(): Saved {
  try {
    const s = JSON.parse(localStorage.getItem(STORE) ?? "");
    const f = fresh();
    const okRes = (r: unknown): r is Results => !!r && STAGE_KEYS.every(k => Array.isArray((r as Results)[k]));
    return {
      real: okRes(s.real) ? withShipped(s.real) : f.real, whatIf: okRes(s.whatIf) ? s.whatIf : f.whatIf,
      adj: s.adj && typeof s.adj === "object" ? s.adj : f.adj,
      locked: Array.isArray(s.locked) && s.locked.length === 3 ? s.locked : f.locked,
      runs: [5000, 20000, 50000].includes(s.runs) ? s.runs : f.runs,
      sigma: typeof s.sigma === "number" ? s.sigma : f.sigma,
    };
  } catch { return fresh(); }
}

/* ---------------- helpers ---------------- */
const pct = (x: number, d = 0) => (x * 100).toFixed(d) + "%";
const merge = (real: Results, whatIf: Results): Results => {
  const out = emptyResults();
  for (const k of STAGE_KEYS) {
    const realKeys = new Set(real[k].map(r => pairKey(r.a, r.b)));
    out[k] = [...real[k], ...whatIf[k].filter(r => !realKeys.has(pairKey(r.a, r.b)))];
  }
  return out;
};
const setResult = (res: Results, k: StageKey, a: TeamId, b: TeamId, winner: TeamId | null): Results => {
  const list = res[k].filter(r => pairKey(r.a, r.b) !== pairKey(a, b));
  if (winner !== null) list.push({ a, b, winner });
  return { ...res, [k]: list };
};
const findResult = (res: Results, k: StageKey, a: TeamId, b: TeamId) => res[k].find(r => pairKey(r.a, r.b) === pairKey(a, b));

/* ---------------- simulation runner ----------------
 * Prefers the background worker. The worker says "ready" as soon as it starts
 * and reports progress while it runs, so we only give up on it if it never
 * starts (blocked) or goes silent - not because a big run is slow on a phone.
 * Fallback runs the same batched code on the page, yielding between batches.
 */
function useSim(req: Omit<SimRequest, "id">) {
  const [resp, setResp] = useState<SimResponse | null>(null);
  const [progress, setProgress] = useState<number | null>(0);
  const worker = useRef<Worker | null>(null);
  const ready = useRef(false);
  const seq = useRef(0);
  const watchdog = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lastReq = useRef(req);
  lastReq.current = req;

  const finish = (r: SimResponse | null) => { if (r && r.id === seq.current) { setResp(r); setProgress(null); } };
  const runOnPage = (id: number) => {
    computeBatched({ ...lastReq.current, id }, "page",
      p => { if (id === seq.current) setProgress(p); },
      () => new Promise(res => setTimeout(res, 0)),
      () => id !== seq.current).then(finish);
  };
  const killWorker = () => {
    clearTimeout(watchdog.current);
    try { worker.current?.terminate(); } catch { /* ignore */ }
    worker.current = null;
  };
  const giveUpOnWorker = () => { if (!worker.current) return; killWorker(); runOnPage(seq.current); };
  const arm = (ms: number) => { clearTimeout(watchdog.current); watchdog.current = setTimeout(giveUpOnWorker, ms); };

  useEffect(() => {
    try {
      // Inlined worker (blob: URL), so the page needs no separate worker file.
      worker.current = new SimWorker();
      worker.current.onmessage = (e: MessageEvent<SimMessage>) => {
        const m = e.data;
        if (m.kind === "ready") { ready.current = true; arm(20000); return; }
        if (m.id !== seq.current) return;
        arm(20000); // still alive
        if (m.kind === "progress") { setProgress(m.progress); return; }
        clearTimeout(watchdog.current);
        if (m.error) { killWorker(); runOnPage(m.id); return; }
        finish(m);
      };
      worker.current.onerror = () => giveUpOnWorker();
      arm(4000); // must at least say "ready" within 4s
    } catch { worker.current = null; }
    return () => killWorker();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const key = JSON.stringify(req);
  useEffect(() => {
    const id = ++seq.current;
    setProgress(0);
    const t = setTimeout(() => {
      if (worker.current) { worker.current.postMessage({ ...lastReq.current, id }); if (ready.current) arm(20000); }
      else runOnPage(id);
    }, 150);
    return () => clearTimeout(t);
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return { resp, busy: progress !== null, progress: progress ?? 1 };
}

/* ================================================================ */
export function App() {
  const [st, setSt] = useState<Saved>(load);
  // Open on the first stage that isn't finished in real life. 0..2 Swiss stages, 3 playoffs, 4 overview, 5 model
  const [tab, setTab] = useState<number>(() => {
    const t = runTournament(EV, st.real, favouriteDecider(EV));
    const open = t.stages.findIndex((o, i) => !o.matches.every(m => findResult(st.real, STAGE_KEYS[i], m.a, m.b)));
    return open === -1 ? 3 : open;
  });
  useEffect(() => { try { localStorage.setItem(STORE, JSON.stringify(st)); } catch { /* ignore */ } }, [st]);

  const ev: EventConfig = useMemo(() => ({
    ...EV, teams: EV.teams.map(t => ({ ...t, rating: t.rating + (st.adj[t.id] ?? 0) })),
  }), [st.adj]);
  const merged = useMemo(() => merge(st.real, st.whatIf), [st.real, st.whatIf]);
  const proj: TournamentOutcome = useMemo(() => runTournament(ev, merged, favouriteDecider(ev)), [ev, merged]);
  const { resp, busy, progress } = useSim({ ev, results: merged, runs: st.runs, sigma: st.sigma, locked: st.locked });

  const name = (id: TeamId) => EV.teams[id].name;
  const isReal = (k: StageKey, a: TeamId, b: TeamId) => !!findResult(st.real, k, a, b);

  // Is this match's pairing fixed by real results (so a click records a real result)?
  const stageRealDone = (s: number) => proj.stages[s].matches.every(m => isReal(STAGE_KEYS[s], m.a, m.b));
  const determined = (s: number, round: number) => {
    for (let p = 0; p < s; p++) if (!stageRealDone(p)) return false;
    if (s === 3) {
      if (!stageRealDone(2)) return false;
      const need = round === 1 ? [] : round === 2 ? ["QF1", "QF2", "QF3", "QF4"] : ["SF1", "SF2"];
      return proj.playoffs.matches.filter(m => need.includes(m.slot)).every(m => isReal("playoffs", m.a, m.b));
    }
    return proj.stages[s].matches.filter(m => m.round < round).every(m => isReal(STAGE_KEYS[s], m.a, m.b));
  };

  function pick(s: number, round: number, a: TeamId, b: TeamId, team: TeamId) {
    const k = STAGE_KEYS[s];
    const real = determined(s, round);
    setSt(prev => {
      const src = real ? prev.real : prev.whatIf;
      const cur = findResult(src, k, a, b) ?? (real ? undefined : findResult(prev.real, k, a, b));
      const winner = cur?.winner === team ? null : team;
      if (!real && findResult(prev.real, k, a, b)) {
        // editing a real result from a non-determined position: treat as real edit
        return { ...prev, real: setResult(prev.real, k, a, b, winner) };
      }
      return real ? { ...prev, real: setResult(prev.real, k, a, b, winner) }
                  : { ...prev, whatIf: setResult(prev.whatIf, k, a, b, winner) };
    });
  }
  const unused = proj.stages.flatMap((o, s) => o.unused.filter(r => isReal(STAGE_KEYS[s], r.a, r.b)).map(r => ({ s, r })));

  const tabs = ["Stage 1", "Stage 2", "Stage 3", "Playoffs", "Title odds", "Model"];
  const whatIfCount = STAGE_KEYS.reduce((n, k) => n + st.whatIf[k].length, 0);
  const realCount = STAGE_KEYS.reduce((n, k) => n + st.real[k].length, 0);

  return (
    <div className="wrap">
      <header className="top">
        <div>
          <h1>{EV.name} <span className="accent">Pick'em</span></h1>
          <p className="muted small">
            Ratings from Valve VRS match history, Feb 2024 – {EV.meta.trainedThrough} ·
            {" "}{realCount} real result{realCount === 1 ? "" : "s"} entered
            {whatIfCount > 0 && <> · <b className="warn">{whatIfCount} what-if</b></>}
          </p>
        </div>
        <div className="status">
          {busy
            ? <span className="muted small"><span className="spinner" aria-hidden="true" /> Simulating {Math.round(progress * 100)}%</span>
            : resp && <span className="muted small" title={resp.where === "page" ? "Your browser blocked the background worker, so the simulation runs on the page itself." : undefined}>
                {resp.runs.toLocaleString()} sims · {(resp.ms / 1000).toFixed(1)}s{resp.where === "page" ? " · on page" : ""}</span>}
        </div>
      </header>

      <nav className="tabs" role="tablist">
        {tabs.map((t, i) => <button key={t} role="tab" aria-selected={tab === i} className={tab === i ? "tab on" : "tab"} onClick={() => setTab(i)}>{t}</button>)}
      </nav>

      {unused.length > 0 && <div className="banner bad">
        {unused.map(({ s, r }) => <div key={s + pairKey(r.a, r.b)}>
          Stage {s + 1}: entered result {name(r.a)} vs {name(r.b)} doesn't match any pairing the rules produce.
          {" "}<button className="link" onClick={() => setSt(p => ({ ...p, real: setResult(p.real, STAGE_KEYS[s], r.a, r.b, null) }))}>remove</button>
        </div>)}
      </div>}

      {tab < 3 && <StageView s={tab} ev={ev} proj={proj} resp={resp} st={st} setSt={setSt}
        isReal={(a, b) => isReal(STAGE_KEYS[tab], a, b)} determined={r => determined(tab, r)}
        onPick={(round, a, b, t) => pick(tab, round, a, b, t)} />}
      {tab === 3 && <PlayoffView ev={ev} proj={proj} resp={resp} isReal={(a, b) => isReal("playoffs", a, b)}
        determined={r => determined(3, r)} onPick={(round, a, b, t) => pick(3, round, a, b, t)} />}
      {tab === 4 && <Overview ev={ev} resp={resp} st={st} setSt={setSt} />}
      {tab === 5 && <ModelView st={st} setSt={setSt} />}

      <footer className="muted small">
        Click a team in a match to set the winner. Matches whose pairing is already fixed by real results record a
        <b className="ok"> real result ✓</b>; later matches record a <b className="warn">what-if ✎</b> that only changes the projection.
        Click the same team again to clear.
      </footer>
    </div>
  );
}

/* ================================================================ */
function MatchCard({ m, ev, real, whatIf, onPick }: {
  m: { a: TeamId; b: TeamId; bestOf: number; winner: TeamId; known: boolean };
  ev: EventConfig; real: boolean; whatIf: boolean; onPick: (t: TeamId) => void;
}) {
  const p = winProb(ev, m.a, m.b, m.bestOf as 1 | 3 | 5);
  const cls = real ? "match real" : whatIf ? "match whatif" : "match";
  const Side = ({ t, q }: { t: TeamId; q: number }) => (
    <button className={"side" + (m.winner === t ? " win" : "")} onClick={() => onPick(t)}
      title={real ? "Real result" : "Click to set winner"}>
      <span className="tn">{ev.teams[t].name}</span>
      <span className="tp">{real || whatIf ? (m.winner === t ? "W" : "") : pct(q)}</span>
    </button>
  );
  return (
    <div className={cls}>
      <div className="mhead"><span>Bo{m.bestOf}</span><span>{real ? "✓ result" : whatIf ? "✎ what-if" : "projected"}</span></div>
      <Side t={m.a} q={p} />
      <Side t={m.b} q={1 - p} />
    </div>
  );
}

/* ---------------- Swiss stage ---------------- */
function StageView({ s, ev, proj, resp, st, setSt, isReal, determined, onPick }: {
  s: number; ev: EventConfig; proj: TournamentOutcome; resp: SimResponse | null; st: Saved;
  setSt: React.Dispatch<React.SetStateAction<Saved>>;
  isReal: (a: TeamId, b: TeamId) => boolean; determined: (round: number) => boolean;
  onPick: (round: number, a: TeamId, b: TeamId, t: TeamId) => void;
}) {
  const o = proj.stages[s];
  const rounds = [1, 2, 3, 4, 5];
  const byRound = (r: number) => {
    const g = new Map<string, StageMatch[]>();
    for (const m of o.matches.filter(x => x.round === r)) (g.get(m.group) ?? g.set(m.group, []).get(m.group)!).push(m);
    return [...g.entries()];
  };
  const fieldKnown = s === 0 || proj.stages.slice(0, s).every(x => x.matches.every(m => m.known));
  const rows = resp ? resp.summary.filter(t => t.stage[s].play > 0).sort((a, b) => b.stage[s].adv - a.stage[s].adv || b.stage[s].play - a.stage[s].play) : [];
  const picks = resp?.picks[s] ?? null;
  const catOf = new Map<TeamId, Category>();
  if (picks) for (const c of ["3-0", "adv", "0-3"] as Category[]) picks.picks[c].forEach(t => catOf.set(t, c));
  const locked = st.locked[s] ?? {};
  const lockedCat = (t: TeamId) => (["3-0", "adv", "0-3"] as Category[]).find(c => (locked[c] ?? []).includes(t));
  const setLock = (t: TeamId, c: Category | "") => setSt(p => {
    const L = p.locked.map(x => ({ ...x }));
    const cur: Partial<SwissPicks> = {};
    for (const k of ["3-0", "adv", "0-3"] as Category[]) cur[k] = (L[s][k] ?? []).filter(x => x !== t);
    if (c) cur[c] = [...(cur[c] ?? []), t];
    L[s] = cur;
    return { ...p, locked: L };
  });
  const lockCount = Object.values(locked).reduce((n, l) => n + (l?.length ?? 0), 0);

  return (
    <section>
      {!fieldKnown && <div className="banner">Stage {s + 1}'s field depends on Stage {s}. Teams 9–16 below are the projected
        qualifiers; odds and picks already average over every possible field.</div>}

      <h2>Bracket</h2>
      <div className="bracket">
        {rounds.map(r => (
          <div className="round" key={r}>
            <div className="rhead">Round {r}{determined(r) ? "" : <span className="muted"> · projected</span>}</div>
            {byRound(r).map(([g, ms]) => (
              <div className="group" key={g}>
                <div className="gtag">{g}</div>
                {ms.map(m => <MatchCard key={pairKey(m.a, m.b)} m={m} ev={ev} real={isReal(m.a, m.b)}
                  whatIf={m.known && !isReal(m.a, m.b)} onPick={t => onPick(r, m.a, m.b, t)} />)}
              </div>
            ))}
          </div>
        ))}
      </div>
      <p className="muted small zones-note">Final records if every remaining match goes to the favourite. This is one
        scenario, not the pick advice: the Best Pick'em panel uses all simulations.</p>
      <div className="zones">
        {(["3-0", "3-1", "3-2", "2-3", "1-3", "0-3"]).map(rec => (
          <div key={rec} className={"zone " + (rec[0] === "3" ? "adv" : "elim")}>
            <b>{rec}</b> {o.standings.filter(t => `${o.record.get(t)!.w}-${o.record.get(t)!.l}` === rec).map(t => ev.teams[t].name).join(", ")}
          </div>
        ))}
      </div>

      <div className="cols">
        <div className="panel grow">
          <h2>Odds <span className="muted small">(probability of each final record)</span></h2>
          {!resp ? <p className="muted">Simulating…</p> : (
            <div className="scroll">
              <table className="odds">
                <thead><tr><th>Team</th>{s > 0 && <th title="Probability the team is in this stage">In</th>}<th>Adv</th>
                  {RECORDS.map(r => <th key={r}>{r}</th>)}<th>Lock pick</th></tr></thead>
                <tbody>{rows.map(t => {
                  const x = t.stage[s], play = x.play;
                  const best = Math.max(...x.rec);
                  return <tr key={t.id}>
                    <td><span className="tname">{ev.teams[t.id].name}</span>{catOf.has(t.id) && <span className={"chip c" + catOf.get(t.id)}>{catOf.get(t.id)}</span>}</td>
                    {s > 0 && <td className="num">{pct(play)}</td>}
                    <td className="num"><Bar v={x.adv} cls="g" />{pct(x.adv)}</td>
                    {x.rec.map((v, i) => <td key={i} className={"num" + (v === best && v > 0 ? " hi" : "")}>{pct(v)}</td>)}
                    <td><select value={lockedCat(t.id) ?? ""} onChange={e => setLock(t.id, e.target.value as Category | "")}
                      aria-label={`Lock pick for ${ev.teams[t.id].name}`}>
                      <option value="">—</option><option value="3-0">3-0</option><option value="adv">adv</option><option value="0-3">0-3</option>
                    </select></td>
                  </tr>;
                })}</tbody>
              </table>
            </div>
          )}
        </div>

        <div className="panel picks">
          <h2>Best Pick'em</h2>
          {!picks ? <p className="muted">Simulating…</p> : <>
            <div className="big">{pct(picks.pPass, 1)}</div>
            <p className="muted small">chance of 5+ correct · expected {picks.expected.toFixed(2)} correct
              {lockCount > 0 && <> · {lockCount} pick{lockCount > 1 ? "s" : ""} locked by you</>}</p>
            {(["3-0", "adv", "0-3"] as Category[]).map(c => (
              <div key={c} className="pickgroup">
                <div className="plabel">{c === "adv" ? "Advance (3-1 / 3-2)" : c}</div>
                {picks.perPick.filter(p => p.cat === c).map(p => (
                  <div key={p.team} className="pickrow">
                    <span>{ev.teams[p.team].name}{lockedCat(p.team) === c && " 🔒"}</span><span className="num">{pct(p.p)}</span>
                  </div>
                ))}
              </div>
            ))}
            <div className="dist" aria-label="Distribution of correct picks">
              {picks.dist.map((v, k) => <div key={k} className={"dbar" + (k >= 5 ? " pass" : "")} title={`${k} correct: ${pct(v, 1)}`}>
                <i style={{ height: `${Math.min(100, v * 300)}%` }} /><span>{k}</span></div>)}
            </div>
            <p className="muted small">Picks are chosen jointly to maximise the pass chance over all simulations, not one team at a time —
              e.g. a favourite can be worth more as an "advance" pick than a 3-0 pick.</p>
            {lockCount > 0 && <button className="btn ghost" onClick={() => setSt(p => { const L = p.locked.slice(); L[s] = {}; return { ...p, locked: L }; })}>Clear locks</button>}
          </>}
        </div>
      </div>
    </section>
  );
}

const Bar = ({ v, cls }: { v: number; cls: string }) => <span className={"bar " + cls}><i style={{ width: pct(v) }} /></span>;

/* ---------------- Playoffs ---------------- */
function PlayoffView({ ev, proj, resp, isReal, determined, onPick }: {
  ev: EventConfig; proj: TournamentOutcome; resp: SimResponse | null;
  isReal: (a: TeamId, b: TeamId) => boolean; determined: (round: number) => boolean;
  onPick: (round: number, a: TeamId, b: TeamId, t: TeamId) => void;
}) {
  const ms = proj.playoffs.matches;
  const col = (slots: string[], round: number, title: string) => (
    <div className="round"><div className="rhead">{title}{determined(round) ? "" : <span className="muted"> · projected</span>}</div>
      {ms.filter(m => slots.includes(m.slot)).map(m => <MatchCard key={m.slot} m={m} ev={ev} real={isReal(m.a, m.b)}
        whatIf={m.known && !isReal(m.a, m.b)} onPick={t => onPick(round, m.a, m.b, t)} />)}
    </div>
  );
  const b = resp?.bracket;
  const slotNames = ["QF1", "QF2", "QF3", "QF4", "SF1", "SF2", "Final"];
  return (
    <section>
      <h2>Projected bracket</h2>
      <div className="bracket">
        {col(["QF1", "QF2", "QF3", "QF4"], 1, "Quarterfinals")}
        {col(["SF1", "SF2"], 2, "Semifinals")}
        {col(["F"], 3, "Grand final")}
      </div>
      <div className="panel">
        <h2>Best bracket picks</h2>
        {b ? <>
          <p className="muted small">Expected {b.expected.toFixed(2)} of 7 correct · perfect bracket {pct(b.pPerfect, 1)}</p>
          {b.slots.map((t, i) => <div key={i} className="pickrow"><span>{slotNames[i]}: <b>{ev.teams[t].name}</b></span><span className="num">{pct(b.pSlot[i])}</span></div>)}
        </> : <p className="muted">Available once Stage 3 is finished and the 8 playoff teams are seeded. Until then, see Title odds.</p>}
      </div>
    </section>
  );
}

/* ---------------- Overview ---------------- */
function Overview({ ev, resp, st, setSt }: { ev: EventConfig; resp: SimResponse | null; st: Saved; setSt: React.Dispatch<React.SetStateAction<Saved>> }) {
  if (!resp) return <p className="muted">Simulating…</p>;
  const rows = resp.summary.slice().sort((a, b) => b.champion - a.champion || b.playoffs - a.playoffs);
  const startStage = (id: number) => ev.stage1.includes(id) ? 1 : ev.stage2Invites.includes(id) ? 2 : 3;
  return (
    <section className="panel">
      <h2>Title odds</h2>
      <div className="scroll">
        <table className="odds">
          <thead><tr><th>Team</th><th>Starts</th><th>Rating</th><th>Adjust</th><th>Playoffs</th><th>Semis</th><th>Final</th><th>Champion</th></tr></thead>
          <tbody>{rows.map(t => {
            const team = EV.teams[t.id];
            return <tr key={t.id}>
              <td><span className="tname">{team.name}</span>{team.note && <div className="note">{team.note}</div>}</td>
              <td className="num">Stage {startStage(t.id)}</td>
              <td className="num">{ev.teams[t.id].rating.toFixed(0)}</td>
              <td><input type="number" step={10} value={st.adj[t.id] ?? 0} aria-label={`Rating adjustment for ${team.name}`}
                onChange={e => setSt(p => ({ ...p, adj: { ...p.adj, [t.id]: Number(e.target.value) || 0 } }))} /></td>
              <td className="num">{pct(t.playoffs, 1)}</td>
              <td className="num">{pct(t.semis, 1)}</td>
              <td className="num">{pct(t.final, 1)}</td>
              <td className="num"><Bar v={t.champion / Math.max(0.0001, rows[0].champion)} cls="a" />{pct(t.champion, 1)}</td>
            </tr>;
          })}</tbody>
        </table>
      </div>
      <p className="muted small">Adjust shifts a team's rating (Elo points; +40 ≈ +5–6 points of win chance vs an equal team). Use it for news the data can't see.</p>
    </section>
  );
}

/* ---------------- Model / settings ---------------- */
function ModelView({ st, setSt }: { st: Saved; setSt: React.Dispatch<React.SetStateAction<Saved>> }) {
  const bt = EV.meta.backtest;
  const fileRef = useRef<HTMLInputElement>(null);
  const [msg, setMsg] = useState("");
  const [armed, setArmed] = useState(false);
  const [paste, setPaste] = useState("");
  const resultsText = JSON.stringify({ real: st.real });
  const copyJson = async () => {
    try { await navigator.clipboard.writeText(resultsText); setMsg("Results copied. Paste them into another browser to carry them over."); }
    catch { setPaste(resultsText); setMsg("Copy blocked here. Select the text below and copy it yourself."); }
  };
  const importText = (text: string) => {
    try {
      const d = JSON.parse(text);
      if (!d.real) throw new Error();
      setSt(p => ({ ...p, real: { ...emptyResults(), ...d.real } })); setMsg("Results imported."); setPaste("");
    } catch { setMsg("That isn't a results export. Use the text from Copy results."); }
  };
  return (
    <section className="cols">
      <div className="panel grow">
        <h2>How the predictions work</h2>
        <ol className="prose">
          <li><b>Data.</b> Every series result in Valve's Regional Standings repo (Feb 2024 → {EV.meta.trainedThrough}), ~37k series.</li>
          <li><b>Ratings.</b> Half player-Elo (a lineup is the mean of its five players, so roster changes and stand-ins are handled), half team-Elo.
            Stand-ins count at the lower of their own and the replaced player's rating, minus {EV.meta.standInPenalty} for cohesion.</li>
          <li><b>Backtest.</b> Tuned on 2025, tested on 2026 matches between VRS top-40 teams:
            {" "}{Object.entries(bt).map(([k, v]) => `${k} ${pct(v.testTop.acc, 1)} (log-loss ${v.testTop.ll.toFixed(3)})`).join(" · ")}.</li>
          <li><b>Formats.</b> Probabilities are calibrated as Bo3; the single-map chance p is backed out of P = p²(3−2p), so Bo1s are closer to coin-flips and the Bo5 final less so.</li>
          <li><b>Swiss rules.</b> Valve's Major rulebook: 1v9 openers, high-vs-low in rounds 2–3, the 15-row table in rounds 4–5, Bo3 for every advancement/elimination match, Buchholz seeding, invites as seeds 1–8 in Stages 2–3.</li>
          <li><b>Simulation.</b> Each run gives every team a random form offset (σ = {st.sigma} Elo) kept for the whole run, so upsets are correlated the way real form is.</li>
        </ol>
      </div>
      <div className="panel">
        <h2>Settings</h2>
        <label className="field">Simulations
          <select value={st.runs} onChange={e => setSt(p => ({ ...p, runs: Number(e.target.value) }))}>
            {[5000, 20000, 50000].map(n => <option key={n} value={n}>{n.toLocaleString()}</option>)}
          </select></label>
        <label className="field">Form uncertainty σ: {st.sigma}
          <input type="range" min={0} max={80} step={5} value={st.sigma} onChange={e => setSt(p => ({ ...p, sigma: Number(e.target.value) }))} /></label>
        <div className="btns">
          <button className="btn ghost" onClick={() => setSt(p => ({ ...p, whatIf: emptyResults() }))}>Clear what-ifs</button>
          <button className="btn ghost" onClick={copyJson}>Copy results</button>
          <button className="btn ghost" onClick={() => fileRef.current?.click()}>Import from file</button>
          <input ref={fileRef} id="import-file" type="file" accept="application/json" hidden onChange={async e => { const f = e.target.files?.[0]; if (f) importText(await f.text()); }} />
          {armed
            ? <><button className="btn danger" onClick={() => { setSt(fresh()); setArmed(false); setMsg("Everything cleared."); }}>Yes, clear everything</button>
                <button className="btn ghost" onClick={() => setArmed(false)}>Cancel</button></>
            : <button className="btn danger" onClick={() => setArmed(true)}>Reset everything</button>}
        </div>
        <label className="field" htmlFor="paste-results">Paste results to import
          <textarea id="paste-results" rows={3} value={paste} onChange={e => setPaste(e.target.value)} placeholder='{"real": …}' /></label>
        {paste && <button className="btn ghost" onClick={() => importText(paste)}>Import pasted results</button>}
        {msg && <p className="small" role="status">{msg}</p>}
        <h3>Sources</h3>
        <ul className="small muted">{EV.meta.sources.map(s => <li key={s}>{s}</li>)}</ul>
      </div>
    </section>
  );
}

export type { Result };
