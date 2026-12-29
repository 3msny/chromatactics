# chromatactics
a puzzle game about colors

play at https://3msny.github.io/chromatactics/

## Precomputed CPU strategies

Generate a strategy for a campaign level with Node.js:

```sh
node scripts/precompute-strategy.js lv_1
```

For a smaller opening policy with exact live solving in the final plies:

```sh
node scripts/precompute-strategy.js lvl_noflp --cutoff 3 --profile-frontier 100
```

The generator branches over every legal player card-and-cell choice, follows one
deterministic exact-optimal CPU move at each CPU turn, and deduplicates repeated
positions. It writes the policy to `strategies/<level-id>.json` and updates
`strategies/manifest.json`. The game preloads a matching strategy for the active
level and uses it for CPU moves; if a level has no matching generated policy, it
falls back to the regular solver. A changed level hash invalidates its old file.
At cutoff CPU states, the game invokes the exact solver without a time limit;
the generator can sample those states to measure live-solve latency.

The first-level pilot is included as `strategies/lv_1.json`. It covers 1,683
exact CPU decision states. With duplicate-card solve caching and same-level
transposition-table reuse, generation took about 0.5 seconds and occupied about
470 KiB in the measured run. Strategy trees can grow rapidly with level length,
so measure each level before generating a complete campaign.
