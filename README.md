# chromatactics
a puzzle game about colors

play at https://3msny.github.io/chromatactics/

## Precomputed CPU strategies

Generate a strategy for a campaign level with Node.js:

```sh
node scripts/precompute-strategy.js lv_1 --cutoff 2 --profile-frontier 100
```

The generator branches over distinct player card-and-cell choices, follows one
deterministic exact-optimal CPU move at each CPU turn, and deduplicates repeated
positions. Identical player cards share a canonical hand mask in both generation
and runtime lookup. Positions also share a canonical D4 board orientation when
no remaining card uses row- or column-specific scoring; stored moves are mapped
back to the live board on lookup. It writes the policy to `strategies/<level-id>.json` and updates
`strategies/manifest.json`. The game preloads a matching strategy for the active
level and uses it for CPU moves; if a level has no matching generated policy, it
falls back to the regular solver. A changed level hash invalidates its old file.
Regenerate policies created before the D4 format change.
At cutoff CPU states, the game invokes the exact solver without a time limit;
the generator can sample those states to measure live-solve latency.
In Dev Mode, open **Strategy** to inspect whether the active level's generated
policy loaded, its cutoff and profiling stats, and whether CPU turns are using
the book or a live-solver fallback. The browser cannot observe an offline
precompute process while it is running.
Open **Engine** to search the current position and inspect the top candidate
moves with their expected final point differential (you minus CPU).
The Builder's **Verify Solvability** and **Exact Verify** actions update the
candidate evaluations as root moves finish at each search depth. These live
values are provisional estimates; the displayed candidates and evaluations
can change as deeper search results arrive. Browsers using the synchronous
solver fallback show the final candidates instead of live updates.

## Solver files

`scripts/solver-core.js` contains the exact search engine and is shared by the
page's synchronous fallback, the Web Worker, and the strategy precompute
script. `scripts/solver-worker.js` handles worker requests and streams
candidate progress; `index.html` owns the UI and solver lifecycle.
Run the solver regression tests with `node --test tests/solver-core.test.js`.

The first-level pilot is included as `strategies/lv_1.json`. With a two-ply
cutoff, it has 314 unique live-solver frontier states and occupies 576 bytes.
Profiling the first 100 frontier states took 89 ms total, with a 1 ms p95 and
9 ms max in the measured run. Strategy trees can grow rapidly with level length,
so measure each level before generating a complete campaign.
