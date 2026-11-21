import { bo3FromMap, bo5FromMap, mapFromBo3 } from "../model/ratings";

export type BestOf = 1 | 3 | 5;

/**
 * Win probabilities from ratings.
 *
 * The model is calibrated on series results, which we treat as Bo3:
 *   P_bo3(A beats B) = 1 / (1 + 10^(-c * (Ra - Rb) / 400))
 * The single-map probability p solves P_bo3 = p^2 (3 - 2p); Bo1 uses p and
 * Bo5 is derived from p. Map probabilities are looked up in a precomputed table
 * (rating diff in 1-point steps) so Monte Carlo stays fast.
 */
const RANGE = 1500;
let table: Float64Array | null = null;
let tableC = NaN;

function buildTable(c: number) {
  table = new Float64Array(2 * RANGE + 1);
  for (let d = -RANGE; d <= RANGE; d++) {
    const P = 1 / (1 + Math.pow(10, (-c * d) / 400));
    table[d + RANGE] = mapFromBo3(P);
  }
  tableC = c;
}

export function mapProb(diff: number, c: number): number {
  if (!table || tableC !== c) buildTable(c);
  const d = Math.max(-RANGE, Math.min(RANGE, Math.round(diff)));
  return table![d + RANGE];
}

export function seriesProb(diff: number, c: number, bestOf: BestOf): number {
  const p = mapProb(diff, c);
  return bestOf === 1 ? p : bestOf === 3 ? bo3FromMap(p) : bo5FromMap(p);
}
