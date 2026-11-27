/**
 * data/results.input.json ([winner, loser] by display name) -> src/data/results.json
 * (team ids), and checks every result lands on a pairing the rulebook produces.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { runTournament, favouriteDecider, type EventConfig, type Results } from "../src/engine/tournament";

const ev: EventConfig = JSON.parse(readFileSync("src/data/event.json", "utf8"));
const input = JSON.parse(readFileSync("data/results.input.json", "utf8"));
const id = (n: string) => { const t = ev.teams.find(x => x.name === n); if (!t) throw new Error(`unknown team ${n}`); return t.id; };
const res: Results = { stage1: [], stage2: [], stage3: [], playoffs: [] };
for (const k of Object.keys(res) as (keyof Results)[])
  res[k] = (input[k] as [string, string][]).map(([w, l]) => ({ a: id(w), b: id(l), winner: id(w) }));

const t = runTournament(ev, res, favouriteDecider(ev));
let bad = 0;
t.stages.forEach((s, i) => {
  for (const u of s.unused) { bad++; console.log(`stage ${i + 1}: ${ev.teams[u.a].name} vs ${ev.teams[u.b].name} is not a rulebook pairing`); }
  const known = s.matches.filter(m => m.known).length;
  if (known) {
    console.log(`Stage ${i + 1}: ${known}/33 results matched`);
    for (const r of ["3-0", "3-1", "3-2", "2-3", "1-3", "0-3"])
      console.log(`  ${r}: ${s.standings.filter(x => `${s.record.get(x)!.w}-${s.record.get(x)!.l}` === r).map(x => ev.teams[x].name).join(", ")}`);
  }
});
const s2 = t.stages[1];
console.log("Stage 2 seeds:", s2.seeds.map((x, i) => `${i + 1}.${ev.teams[x].name}`).join("  "));
console.log("Stage 2 round 1:", s2.matches.filter(m => m.round === 1).map(m => `${ev.teams[m.a].name} v ${ev.teams[m.b].name}`).join(", "));
if (bad) process.exit(1);
writeFileSync("src/data/results.json", JSON.stringify(res));
console.log("wrote src/data/results.json");
