/** Shared request/response types and the batched compute used by the worker and the main-thread fallback. */
import { createSimulation, summarize, type EventConfig, type Results, type TeamSummary } from "../engine/tournament";
import { optimizeBracket, optimizeSwiss, type BracketPick, type SwissPickResult, type SwissPicks } from "../engine/pickem";

export type SimRequest = {
  id: number; ev: EventConfig; results: Results; runs: number; sigma: number;
  locked: Partial<SwissPicks>[]; // per Swiss stage
};
export type SimResponse = {
  id: number; ms: number; runs: number; where: "worker" | "page";
  summary: TeamSummary[];
  picks: (SwissPickResult | null)[];   // per Swiss stage
  bracket: BracketPick | null;
  error?: string;
};
export type SimMessage =
  | { kind: "ready" }
  | { kind: "progress"; id: number; progress: number }
  | ({ kind: "done" } & SimResponse);


/**
 * Runs a request in batches, calling `yieldFn` between batches so the caller can
 * report progress and (on the main thread) let the page repaint. `cancelled`
 * lets a newer request stop an older one early.
 */
export async function computeBatched(
  req: SimRequest, where: SimResponse["where"],
  onProgress: (p: number) => void, yieldFn: () => Promise<void>, cancelled: () => boolean,
): Promise<SimResponse | null> {
  const t0 = performance.now();
  // Smaller batches on the page keep clicks responsive; the worker can take bigger ones.
  const BATCH = where === "page" ? 150 : 500;
  const sim = createSimulation(req.ev, req.results, { runs: req.runs, sigma: req.sigma, seed: 2026 });
  while (!sim.step(BATCH)) {
    onProgress(sim.progress());
    await yieldFn();
    if (cancelled()) return null;
  }
  const s = sim.samples;
  const summary = summarize(s);
  const picks: (SwissPickResult | null)[] = [];
  for (let st = 0; st < 3; st++) {
    try { picks.push(optimizeSwiss(s, st, { locked: req.locked[st] ?? {} })); } catch { picks.push(null); }
    await yieldFn();
    if (cancelled()) return null;
  }
  return { id: req.id, ms: performance.now() - t0, runs: req.runs, where, summary, picks, bracket: optimizeBracket(s) };
}
