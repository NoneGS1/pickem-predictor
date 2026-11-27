/**
 * CLI: simulate the Major from src/data/event.json + data/results.json and
 * print odds and optimal Pick'em picks for a stage.
 *   npx tsx scripts/predict.ts [stage=1] [runs=20000]
 */
import { readFileSync, existsSync } from "node:fs";
import { emptyResults, simulate, summarize, RECORDS, type EventConfig, type Results } from "../src/engine/tournament";
import { optimizeSwiss, optimizeBracket } from "../src/engine/pickem";

const ev: EventConfig = JSON.parse(readFileSync("src/data/event.json", "utf8"));
const results: Results = existsSync("src/data/results.json") ? JSON.parse(readFileSync("src/data/results.json", "utf8")) : emptyResults();
const stage = Number(process.argv[2] ?? 1) - 1;
const runs = Number(process.argv[3] ?? 20000);

const t0 = Date.now();
const s = simulate(ev, results, { runs, sigma: 30, seed: 7 });
const sum = summarize(s);
console.log(`${runs} runs in ${Date.now() - t0} ms\n`);
const name = (id: number) => ev.teams[id].name;
const pct = (x: number) => (100 * x).toFixed(1).padStart(5) + "%";

if (stage < 3) {
  console.log(`Stage ${stage + 1}: P(play) | P(advance) | ${RECORDS.join("  ")}`);
  sum.filter(t => t.stage[stage].play > 0).sort((a, b) => b.stage[stage].adv - a.stage[stage].adv).forEach(t => {
    const st = t.stage[stage];
    console.log(`${name(t.id).padEnd(18)} ${pct(st.play)} ${pct(st.adv)}  ${st.rec.map(pct).join(" ")}`);
  });
  const t1 = Date.now();
  const opt = optimizeSwiss(s, stage);
  console.log(`\nOptimal picks (${Date.now() - t1} ms): P(5+ correct) = ${pct(opt.pPass)}, expected ${opt.expected.toFixed(2)}`);
  for (const p of opt.perPick) console.log(`  ${p.cat.padEnd(4)} ${name(p.team).padEnd(18)} ${pct(p.p)}`);
  console.log("  distribution:", opt.dist.map((x, k) => `${k}:${(100 * x).toFixed(0)}%`).join(" "));
} else {
  const b = optimizeBracket(s);
  console.log(b ? b.slots.map(name) : "playoff field not settled yet");
}
console.log("\nChampion odds:");
sum.sort((a, b) => b.champion - a.champion).slice(0, 12).forEach(t =>
  console.log(`  ${name(t.id).padEnd(18)} champ ${pct(t.champion)}  final ${pct(t.final)}  playoffs ${pct(t.playoffs)}`));
