/**
 * Rating models fit on series results.
 *
 * - "player" Elo: every player carries a rating; a lineup's rating is the mean
 *   of its five players. Results update each player in the lineup. Roster
 *   changes are handled naturally: a new lineup inherits its players' ratings.
 * - "team" Elo: the classic one-rating-per-team-name baseline.
 *
 * Both use the Elo logistic: P(A beats B) = 1 / (1 + 10^(-(Ra-Rb)/400)).
 */

export type Side = { team: string; roster: string[] };
export type MatchRec = { date: string; a: Side; b: Side }; // a = winner

export type EloParams = {
  k: number;          // update size for established entities
  kNew: number;       // update size during an entity's first `provisional` games
  provisional: number;
  init: number;       // starting rating for unseen players/teams
  decayPerDay: number;// pull toward `init` per idle day (0 = none)
};

export const DEFAULT_PARAMS: EloParams = { k: 24, kNew: 64, provisional: 15, init: 1350, decayPerDay: 0 };

export const eloP = (diff: number) => 1 / (1 + Math.pow(10, -diff / 400));

type Ent = { r: number; n: number; last: number };
const dayNum = (d: string) => Math.floor(Date.parse(d) / 86400000);

export class EloModel {
  ents = new Map<string, Ent>();
  constructor(public p: EloParams, public mode: "player" | "team") {}

  private keys(s: Side): string[] {
    // Players when we know the lineup; fall back to a team pseudo-entity.
    if (this.mode === "player" && s.roster.length >= 5) return s.roster.map(x => "p:" + x.toLowerCase());
    return ["t:" + s.team.toLowerCase()];
  }
  private ent(key: string, day: number): Ent {
    let e = this.ents.get(key);
    if (!e) { e = { r: this.p.init, n: 0, last: day }; this.ents.set(key, e); }
    else if (this.p.decayPerDay > 0 && day > e.last) {
      const f = Math.pow(1 - this.p.decayPerDay, day - e.last);
      e.r = this.p.init + (e.r - this.p.init) * f;
      e.last = day;
    }
    return e;
  }
  rating(s: Side, day = Infinity): number {
    const ks = this.keys(s);
    let sum = 0;
    for (const k of ks) {
      const e = this.ents.get(k);
      if (!e) { sum += this.p.init; continue; }
      if (this.p.decayPerDay > 0 && Number.isFinite(day) && day > e.last)
        sum += this.p.init + (e.r - this.p.init) * Math.pow(1 - this.p.decayPerDay, day - e.last);
      else sum += e.r;
    }
    return sum / ks.length;
  }
  /** Probability side a beats side b, before updating. */
  predict(a: Side, b: Side, date: string): number {
    const d = dayNum(date);
    return eloP(this.rating(a, d) - this.rating(b, d));
  }
  /** Update with a result where `a` won. */
  update(a: Side, b: Side, date: string) {
    const d = dayNum(date);
    const ea = this.keys(a).map(k => this.ent(k, d));
    const eb = this.keys(b).map(k => this.ent(k, d));
    const ra = ea.reduce((s, e) => s + e.r, 0) / ea.length;
    const rb = eb.reduce((s, e) => s + e.r, 0) / eb.length;
    const delta = 1 - eloP(ra - rb);
    for (const e of ea) { e.r += (e.n < this.p.provisional ? this.p.kNew : this.p.k) * delta; e.n++; e.last = d; }
    for (const e of eb) { e.r -= (e.n < this.p.provisional ? this.p.kNew : this.p.k) * delta; e.n++; e.last = d; }
  }
}

/* ---------- best-of-N conversion ----------
 * Training data are series results, mostly best-of-3 at the level we care
 * about, so a fitted probability P is treated as a Bo3 series probability. We
 * recover a single-map probability p from P = p^2 (3 - 2p) and use p for Bo1.
 */
export const bo3FromMap = (p: number) => p * p * (3 - 2 * p);
export const bo5FromMap = (p: number) => p * p * p * (10 - 15 * p + 6 * p * p);
export function mapFromBo3(P: number): number {
  let lo = 0, hi = 1;
  for (let i = 0; i < 50; i++) { const m = (lo + hi) / 2; if (bo3FromMap(m) < P) lo = m; else hi = m; }
  return (lo + hi) / 2;
}
