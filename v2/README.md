# Major Pick'em Predictor v2: PGL Major Singapore 2026

A rebuild of the original predictor. It simulates the **whole Major**: Stage 1, Stage 2 and Stage 3 Swiss, then the playoffs. It also **optimizes your Pick'em picks** for each stage.

## Quick start
```bash
npm install
npm run dev          # http://localhost:5173
```
The app ships with `src/data/event.json`, so it runs without fetching any data first.

## Refreshing the data / model
```bash
npm run data:fetch   # clone/update Valve's VRS repo into .cache/vrs
npm run data:build   # -> data/matches.json (~37k series), data/vrs.json
npm run model:fit    # grid search + backtest -> data/model.json
npm run event:build  # -> src/data/event.json (teams, seeds, stand-ins, ratings)
npx tsx scripts/predict.ts 1   # CLI: stage-1 odds + optimal picks
npm test
```

## What's different from v1
| | v1 | v2 |
|---|---|---|
| Data | bo3.gg scraping via a buggy wrapper, per team, live | Valve's own VRS repo: every series since Feb 2024, all 376 ranked rosters |
| Strength | weighted mix of win rate, rating, streak and H2H (no validation) | Elo, half player-based and half team-based, tuned on 2025 and tested on 2026 |
| Formats | every match treated the same | Bo1 / Bo3 / Bo5 from a single-map probability |
| Scope | one 16-team stage | Stage 1 → 2 → 3 → playoffs, chained with the rulebook's seeding |
| Upsets | independent coin flips | each simulated tournament gives every team its own form offset |
| Picks | none | optimizer maximizing P(5+ correct); exact best playoff bracket |
| Roster changes | "new roster" flag | player Elo rates the lineup that actually plays (stand-ins included) |

## Backtest (2026 matches, both teams in the VRS top 40, never used for tuning)
| Model | Accuracy | Log-loss |
|---|---|---|
| VRS points | 60.4% | 0.659 |
| Team Elo | 62.5% | 0.640 |
| Player Elo | 62.6% | 0.645 |
| **Blend (used)** | **63.4%** | **0.641** |

Predicted and actual win rates agree within about 4 points in every bucket with a decent sample size.

## Rules implemented (Valve Major Supplemental Rulebook)
- Round 1 pairs 1v9 … 8v16. Rounds 2–3 pair the highest seed against the lowest seed it hasn't played. Rounds 4–5 use the 15-row priority table.
- Advancement and elimination matches are Bo3; every other match is Bo1.
- After round 1, seeding uses W-L record, then Buchholz (Difficulty Score), then initial seed.
- In Stages 2 and 3, invited teams are seeds 1–8 by pre-event VRS seed, and the advancing teams are seeds 9–16 in their final order. Playoffs are seeded from the Stage 3 final order.
- Pick'em: two 3-0 picks, two 0-3 picks and six 3-1/3-2 advance picks, with no overlap between categories. Five correct passes the stage.

## Known limitations
- VRS data only records series wins and losses: no maps, map pool or Bo type. Treating series as Bo3 is an approximation.
- Valve's data runs to 2026-11-01. Anything after that is missing until Valve publishes its December snapshot.
- A team that rebuilt its roster under an old name carries part of the old name's team Elo (for example GOSH/BC.Game). Use **Adjust** in the Title odds tab if you disagree.
- The form-uncertainty σ (30) and the stand-in penalty (20) are reasoned defaults, not fitted. You can change both.

## Layout
```
scripts/        data pipeline, model fitting, event build, CLI
src/model/      Elo models, best-of conversions
src/engine/     Swiss / playoffs / tournament / Monte Carlo / Pick'em optimizer (+ tests)
src/ui/         React app (simulation runs in a Web Worker)
data/           event input, fitted model (matches/vrs JSON are generated, not committed)
```
